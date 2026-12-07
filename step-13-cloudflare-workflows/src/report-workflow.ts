// The Workflow behind a sales report (step 13). Each step.do is saved when it
// succeeds, so a failure repeats only the step that failed. Every step is safe
// to run twice: it reads, or it changes a row that is still in the expected
// state.
//
// It runs long after the request that started it, so it trusts only the
// tenant envelope's ids, and looks the people up again before each write.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { z } from "zod";
import { forTenant } from "./db";
import {
  emptyTotals,
  finishReport,
  MAX_PAGES,
  mergeTotals,
  readPage,
  REPORT_SQL,
  type Cursor,
} from "./reports";
import { companyTier, resolveTenant } from "./tenant";

export const APPROVAL_EVENT = "report-approval";
export const APPROVAL_TIMEOUT = "3 days";

export const REFUSED_STARTER = "Refused: the person who started this report is no longer a member of the company.";
export const REFUSED_APPROVER = "Refused: the person who approved it is no longer an admin of the company.";
export const EXPIRED = "Nobody approved this report within 3 days, so it was not published. Start a new one.";
export const FAILED = "The report could not be finished. Start a new one.";

export const reportParamsSchema = z.object({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1),
  reportId: z.uuid(),
});
export type ReportParams = z.infer<typeof reportParamsSchema>;

const approvalSchema = z.object({ approverId: z.string().min(1), requestId: z.string().min(1) });

const RETRY: WorkflowStepConfig = {
  retries: { limit: 5, delay: "5 seconds", backoff: "exponential" },
  timeout: "2 minutes",
};

const isTimeout = (error: unknown) =>
  error instanceof Error && (error.name === "WorkflowTimeoutError" || /timed out/i.test(error.message));

type Outcome = { outcome: "published" | "refused" | "expired"; reason?: string };

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep): Promise<Outcome> {
    const parsed = reportParamsSchema.safeParse(event.payload);
    if (!parsed.success) throw new NonRetryableError("These report parameters are not valid.");
    const params = parsed.data;
    try {
      return await this.build(params, step);
    } catch (error) {
      // So get_report_status can say it failed, and at which step.
      await step.do("record-failure", RETRY, async () => {
        await this.inCompany(params, (db) => db.query(REPORT_SQL.end, [params.orgId, params.reportId, "failed", FAILED]));
      });
      throw error;
    }
  }

  private async build(params: ReportParams, step: WorkflowStep): Promise<Outcome> {
    const { orgId, userId, reportId, requestId } = params;
    const key = [orgId, reportId] as const;

    const request = await step.do("check-request", RETRY, async () => {
      const found = await this.inCompany(params, async (db) => {
        const report = (await db.query(REPORT_SQL.find, [...key])).rows[0];
        // Also the answer for a forged company or user: nothing to work on.
        if (!report || report.created_by !== userId) return null;
        await db.query(REPORT_SQL.step, [...key, "check-request"]);
        const newest = (await db.query(REPORT_SQL.newest, [orgId])).rows[0];
        return {
          from: report.period_from as string,
          to: report.period_to as string,
          newestOrderId: newest.order_id as number,
        };
      });
      if (!found) throw new NonRetryableError("No such report for this user.");
      if (!(await this.stillMember(params, userId))) {
        await this.end(params, "refused", REFUSED_STARTER);
        return null;
      }
      return found;
    });
    if (!request) return { outcome: "refused", reason: REFUSED_STARTER };

    const totals = emptyTotals();
    let after: Cursor | null = { date: request.from, orderId: 0 };
    for (let page = 1; after; page++) {
      if (page > MAX_PAGES) throw new NonRetryableError("This year has too many orders for one report.");
      const cursor: Cursor = after;
      const name = `read-orders-page-${page}`;
      const part: Awaited<ReturnType<typeof readPage>> = await step.do(name, RETRY, () =>
        this.inCompany(params, async (db) => {
          await db.query(REPORT_SQL.step, [...key, name]);
          return readPage(db, orgId, request.to, request.newestOrderId, cursor);
        }),
      );
      mergeTotals(totals, part.totals);
      after = part.next;
    }

    const report = await step.do("compute-totals", async () => finishReport(totals));

    const saved = await step.do("save-report", RETRY, async () => {
      if (!(await this.stillMember(params, userId))) {
        await this.end(params, "refused", REFUSED_STARTER);
        return false;
      }
      await this.inCompany(params, (db) => db.query(REPORT_SQL.save, [...key, JSON.stringify(report)]));
      return true;
    });
    if (!saved) return { outcome: "refused", reason: REFUSED_STARTER };

    let approval: z.infer<typeof approvalSchema>;
    try {
      const received = await step.waitForEvent<z.infer<typeof approvalSchema>>("wait-for-approval", {
        type: APPROVAL_EVENT,
        timeout: APPROVAL_TIMEOUT,
      });
      approval = approvalSchema.parse(received.payload);
    } catch (error) {
      // Only the timeout is "nobody approved". Anything else (a bad event, a
      // platform error) goes to the failure path in run().
      if (!isTimeout(error)) throw error;
      await step.do("expire-report", RETRY, () => this.end(params, "expired", EXPIRED));
      return { outcome: "expired", reason: EXPIRED };
    }

    // The consequential action: both people are looked up again right before it.
    return step.do("publish-report", RETRY, async (): Promise<Outcome> => {
      const approver = await resolveTenant(this.env.DB, { sub: approval.approverId, org: orgId }, "org", requestId);
      const reason =
        approver?.role !== "admin"
          ? REFUSED_APPROVER
          : !(await this.stillMember(params, userId))
            ? REFUSED_STARTER
            : null;
      if (reason) {
        await this.end(params, "refused", reason);
        return { outcome: "refused", reason };
      }
      await this.inCompany(params, (db) => db.query(REPORT_SQL.publish, [...key, approval.approverId]));
      return { outcome: "published" };
    });
  }

  // The company's database, whoever the people involved are by now.
  private async inCompany<T>(params: ReportParams, work: Parameters<typeof forTenant<T>>[1]): Promise<T> {
    const tier = await companyTier(this.env.DB, params.orgId);
    return forTenant({ orgId: params.orgId, tier }, work);
  }

  private async stillMember(params: ReportParams, userId: string): Promise<boolean> {
    const claims = { sub: userId, org: params.orgId };
    return (await resolveTenant(this.env.DB, claims, "org", params.requestId)) !== null;
  }

  private async end(params: ReportParams, state: "refused" | "expired", reason: string): Promise<void> {
    await this.inCompany(params, (db) => db.query(REPORT_SQL.end, [params.orgId, params.reportId, state, reason]));
  }
}
