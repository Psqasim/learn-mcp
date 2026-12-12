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
import { planAllowsBackgroundWork, planAllowsInTransaction } from "./billing";

export const APPROVAL_EVENT = "report-approval";
export const APPROVAL_TIMEOUT = "3 days";
export const CONFIRMATION_EVENT = "report-confirmation";
export const CONFIRMATION_TIMEOUT = "1 day";

export const REFUSED_PLAN = "Refused: the company's plan no longer includes sales reports.";
export const REFUSED_STARTER = "Refused: the person who started this report is no longer a member of the company.";
export const REFUSED_APPROVER = "Refused: the person who approved it is no longer an admin of the company.";
export const EXPIRED = "Nobody approved this report within 3 days, so it was not published. Start a new one.";
export const FAILED = "The report could not be finished. Start a new one.";
export const CANCELLED = "Cancelled.";
export const DECLINED = "Cancelled: you chose not to build this report.";
export const NO_ANSWER = "Cancelled: nobody confirmed this large report within a day.";
export const REMOVED = "Cancelled: the person who started this report is no longer a member of the company.";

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

const confirmationSchema = z.object({ userId: z.string().min(1), accept: z.boolean() });

const isTimeout = (error: unknown) =>
  error instanceof Error && (error.name === "WorkflowTimeoutError" || /timed out/i.test(error.message));

type Outcome = { outcome: "published" | "refused" | "expired" | "cancelled"; reason?: string };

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
          cancelled: report.state === "cancelled",
          needsConfirmation: report.needs_confirmation as boolean,
          from: report.period_from as string,
          to: report.period_to as string,
          newestOrderId: newest.order_id as number,
        };
      });
      if (!found) throw new NonRetryableError("No such report for this user.");
      if (!(await this.stillMember(params, userId))) {
        await this.end(params, "refused", REFUSED_STARTER);
        return { refused: REFUSED_STARTER };
      }
      if (!(await this.paid(params))) {
        await this.end(params, "refused", REFUSED_PLAN);
        return { refused: REFUSED_PLAN };
      }
      return found;
    });
    if ("refused" in request) return { outcome: "refused", reason: request.refused };
    if (request.cancelled) return { outcome: "cancelled", reason: CANCELLED };
    let { newestOrderId } = request;
    if (request.needsConfirmation) {
      const stopped = await this.confirm(params, step);
      if (stopped) return { outcome: "cancelled", reason: stopped };
      // Freeze the orders as of the answer, not as of the question, so the
      // report holds what the person was shown plus anything newer.
      newestOrderId = await step.do("note-newest-order", RETRY, () =>
        this.inCompany(params, async (db) => (await db.query(REPORT_SQL.newest, [orgId])).rows[0].order_id as number),
      );
    }

    const totals = emptyTotals();
    let after: Cursor | null = { date: request.from, orderId: 0 };
    for (let page = 1; after; page++) {
      if (page > MAX_PAGES) throw new NonRetryableError("This year has too many orders for one report.");
      const cursor: Cursor = after;
      const name = `read-orders-page-${page}`;
      const part: Awaited<ReturnType<typeof readPage>> = await step.do(name, RETRY, () =>
        this.inCompany(params, async (db) => {
          await db.query(REPORT_SQL.step, [...key, name]);
          return readPage(db, orgId, request.to, newestOrderId, cursor);
        }),
      );
      mergeTotals(totals, part.totals);
      after = part.next;
    }

    const report = await step.do("compute-totals", async () => finishReport(totals));

    const unsaved = await step.do("save-report", RETRY, async (): Promise<Outcome | null> => {
      if (!(await this.stillMember(params, userId))) {
        await this.end(params, "refused", REFUSED_STARTER);
        return { outcome: "refused", reason: REFUSED_STARTER };
      }
      if (!(await this.paid(params))) {
        await this.end(params, "refused", REFUSED_PLAN);
        return { outcome: "refused", reason: REFUSED_PLAN };
      }
      return this.inCompany(params, async (db): Promise<Outcome | null> => {
        const saved = await db.query(REPORT_SQL.save, [...key, JSON.stringify(report)]);
        if (saved.rowCount) return null;
        // Nothing to write to: cancelled meanwhile, or this step already ran.
        const state = (await db.query(REPORT_SQL.find, [...key])).rows[0]?.state;
        return state === "awaiting_approval" ? null : { outcome: "cancelled", reason: CANCELLED };
      });
    });
    if (unsaved) return unsaved;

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
      // The plan is read inside the transaction that publishes, and held until it ends.
      const published = await this.inCompany(params, async (db) => {
        if (!(await planAllowsInTransaction(db, orgId))) return false;
        await db.query(REPORT_SQL.publish, [...key, approval.approverId]);
        return true;
      });
      if (!published) {
        await this.end(params, "refused", REFUSED_PLAN);
        return { outcome: "refused", reason: REFUSED_PLAN };
      }
      return { outcome: "published" };
    });
  }

  // A large report waits for the person who asked for it (the task is
  // input_required). Returns why it stopped, or null to carry on.
  private async confirm(params: ReportParams, step: WorkflowStep): Promise<string | null> {
    const key = [params.orgId, params.reportId];
    await step.do("ask-confirmation", RETRY, async () => {
      await this.inCompany(params, (db) => db.query(REPORT_SQL.ask, key));
    });
    let answer: z.infer<typeof confirmationSchema>;
    try {
      const received = await step.waitForEvent<z.infer<typeof confirmationSchema>>("wait-for-confirmation", {
        type: CONFIRMATION_EVENT,
        timeout: CONFIRMATION_TIMEOUT,
      });
      answer = confirmationSchema.parse(received.payload);
    } catch (error) {
      if (!isTimeout(error)) throw error;
      await step.do("cancel-unanswered", RETRY, () => this.end(params, "cancelled", NO_ANSWER));
      return NO_ANSWER;
    }
    if (answer.userId !== params.userId) throw new NonRetryableError("The answer is not from the person who asked.");
    // The person may have been removed while the report waited.
    return step.do("apply-confirmation", RETRY, async () => {
      const reason = !(await this.stillMember(params, params.userId)) ? REMOVED : answer.accept ? null : DECLINED;
      if (reason) {
        await this.end(params, "cancelled", reason);
        return reason;
      }
      return this.inCompany(params, async (db) => {
        if ((await db.query(REPORT_SQL.resume, key)).rowCount) return null;
        // Nothing resumed: cancelled while the answer was on its way, or this
        // step already ran. Only a running report is worth reading orders for.
        const state = (await db.query(REPORT_SQL.find, key)).rows[0]?.state;
        return state === "running" ? null : CANCELLED;
      });
    });
  }

  // The company's database, whoever the people involved are by now.
  private async inCompany<T>(params: ReportParams, work: Parameters<typeof forTenant<T>>[1]): Promise<T> {
    const tier = await companyTier(this.env.DB, params.orgId);
    return forTenant({ orgId: params.orgId, tier }, work);
  }

  // The company's plan, as it is now (step 20).
  private async paid(params: ReportParams): Promise<boolean> {
    const tier = await companyTier(this.env.DB, params.orgId);
    return planAllowsBackgroundWork({ orgId: params.orgId, tier });
  }

  private async stillMember(params: ReportParams, userId: string): Promise<boolean> {
    const claims = { sub: userId, org: params.orgId };
    return (await resolveTenant(this.env.DB, claims, "org", params.requestId)) !== null;
  }

  private async end(params: ReportParams, state: "refused" | "expired" | "cancelled", reason: string): Promise<void> {
    await this.inCompany(params, (db) => db.query(REPORT_SQL.end, [params.orgId, params.reportId, state, reason]));
  }
}
