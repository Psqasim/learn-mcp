// The report tools: start a run (it answers at once), ask where it is, and
// approve it. The long work is in report-workflow.ts.
import { inSpan } from "./observe";
import { confirmAction, confirmationToken } from "./confirm";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { rateLimit } from "./draft-tools";
import { APPROVAL_EVENT, FAILED } from "./report-workflow";
import { REPORT_SQL, yearEnding, type Report } from "./reports";
import { tenantEnvelope, type TenantContext } from "./tenant";

// Enough for the model to talk about, small enough for its context.
const TOP_SHOWN = 5;

export function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

export const UNAVAILABLE = "The sales database is temporarily unavailable. Wait a moment and try again.";
// The same words for an unknown id, another company's and a colleague's.
const NOT_FOUND = "No such report. Check the ID, or start one with start_sales_report.";

const rowSchema = z.object({ name: z.string(), orders: z.number(), units: z.number(), revenue: z.string() });
const summarySchema = z.object({
  orders: z.number(),
  units: z.number(),
  revenue: z.string(),
  months: z.array(rowSchema),
  topProducts: z.array(rowSchema),
  topCustomers: z.array(rowSchema),
});

export const STATES = [
  "running",
  "awaiting_confirmation",
  "awaiting_approval",
  "published",
  "refused",
  "expired",
  "failed",
  "cancelled",
] as const;

export interface StatusRow {
  report_id: string;
  created_by: string;
  state: (typeof STATES)[number];
  current_step: string;
  reason: string | null;
  data: Report | null;
  period_from: string;
  period_to: string;
  created_at: Date;
  updated_at: Date;
}

// A run is created right after its row. Older than this with no run behind
// it, it was never started.
export const NEVER_STARTED_AFTER_MS = 5 * 60 * 1000;

export async function findReport(tenant: TenantContext, reportId: string | null): Promise<StatusRow | null> {
  return forTenant(tenant, async (db) => {
    const values = [tenant.orgId, tenant.userId, reportId, tenant.role === "admin"];
    return (await db.query<StatusRow>(REPORT_SQL.status, values)).rows[0] ?? null;
  });
}

// A row can be left open by a run that died, or that was never created while
// the database was also down. For an open row, ask the Workflow itself. This
// only changes what is shown: a status tool writes nothing.
async function runGone(row: StatusRow): Promise<boolean> {
  try {
    const { status } = await (await env.SALES_REPORT.get(row.report_id)).status();
    return status === "errored" || status === "terminated";
  } catch (error) {
    // Only "there is no such run" counts. Unreachable: believe the row.
    const missing = /not_found|not found/i.test(error instanceof Error ? error.message : String(error));
    return missing && Date.now() - new Date(row.created_at).getTime() > NEVER_STARTED_AFTER_MS;
  }
}

// Records the report, then starts its Workflow run under the same id.
export async function startReport(
  tenant: TenantContext,
  period: { from: string; to: string },
  needsConfirmation: boolean,
): Promise<{ reportId: string } | { error: string }> {
  const reportId = crypto.randomUUID();
  try {
    await forTenant(tenant, (db) =>
      db.query(REPORT_SQL.insert, [tenant.orgId, reportId, tenant.userId, period.from, period.to, needsConfirmation]),
    );
  } catch (error) {
    console.error("Sales database error:", error instanceof Error ? error.message : error);
    return { error: `${UNAVAILABLE} No report was started.` };
  }

  try {
    await inSpan("workflow.create sales report", { "report.id": reportId }, () =>
      env.SALES_REPORT.create({ id: reportId, params: { ...tenantEnvelope(tenant), reportId } }),
    );
  } catch (error) {
    console.error("Workflow start failed:", error instanceof Error ? error.message : error);
    // If this fails too, get_report_status shows it failed after a few minutes.
    await forTenant(tenant, (db) =>
      db.query(REPORT_SQL.end, [tenant.orgId, reportId, "failed", "The report could not be started."]),
    ).catch(() => {});
    return { error: "The report could not be started. Wait a moment and try again." };
  }
  return { reportId };
}

// What a person is told about a report: the same for get_report_status and for
// a task's result.
export async function describeReport(row: StatusRow) {
  let { state, reason } = row;
  const open = state === "running" || state === "awaiting_confirmation" || state === "awaiting_approval";
  if (open && (await runGone(row))) {
    state = "failed";
    reason = FAILED;
  }
  // Figures only for a report that was computed and not refused.
  const data = state === "awaiting_approval" || state === "published" ? row.data : null;
  const summary = data && {
    orders: data.orders,
    units: data.units,
    revenue: data.revenue,
    months: data.months,
    topProducts: data.products.slice(0, TOP_SHOWN),
    topCustomers: data.customers.slice(0, TOP_SHOWN),
  };
  const list = (rows: { name: string; revenue: string }[]) => rows.map((r) => `${r.name} ${r.revenue}`).join(", ");
  const text =
    `Report ${row.report_id} (${row.period_from} to ${row.period_to}) is ${state}` +
    (state === "running" || state === "failed" ? `, step ${row.current_step}` : "") +
    "." +
    (reason ? ` ${reason}` : "") +
    (summary
      ? `\n${summary.orders} orders, ${summary.units} units, revenue ${summary.revenue}.` +
        `\nBy month: ${list(summary.months) || "none"}` +
        `\nTop products: ${list(summary.topProducts) || "none"}` +
        `\nTop customers: ${list(summary.topCustomers) || "none"}`
      : "") +
    (state === "awaiting_confirmation" ? "\nIt covers more than a year and is waiting for your confirmation." : "") +
    (state === "awaiting_approval" ? "\nA company admin can publish it with approve_report." : "");
  const result = {
    reportId: row.report_id,
    state,
    currentStep: row.current_step,
    from: row.period_from,
    to: row.period_to,
    reason,
    summary,
  };
  return { text, result };
}

export function registerReportTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "start_sales_report",
    {
      title: "Start a yearly sales report",
      description:
        "The plain way to start a one-year report; prefer generate_sales_report. " +
        "Build a report of one year of your company's sales: totals by month, product and customer. The work runs " +
        "in the background, so this returns a report ID at once; call get_report_status with that ID to follow it. " +
        "When it is ready it waits for a company admin to approve it (approve_report) before it is published to the " +
        "company. Each call starts a new report, so don't call it again to check progress.",
      inputSchema: z
        .object({
          endDate: z.iso
            .date()
            .optional()
            .describe("The last day of the year to report (YYYY-MM-DD). Default: today. Can't be in the future."),
        })
        .strict(),
      outputSchema: z.object({ reportId: z.string(), from: z.string(), to: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ endDate }) => {
      const limited = await rateLimit(tenant);
      if (limited) return limited;
      const today = new Date().toISOString().slice(0, 10); // UTC
      if (endDate && endDate > today) {
        return toolError(`The end date ${endDate} is in the future (today is ${today}). Use today or an earlier date.`);
      }
      const period = yearEnding(endDate ?? today);
      const started = await startReport(tenant, period, false);
      if ("error" in started) return toolError(started.error);
      const { reportId } = started;

      const text =
        `Report ${reportId} started for ${period.from} to ${period.to}. ` +
        "Call get_report_status with this report ID to follow it.";
      return { content: [{ type: "text", text }], structuredContent: { reportId, ...period } };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Report status",
      description:
        "Where a sales report is: running (with the current step), awaiting_confirmation, awaiting_approval, " +
        "published, refused, expired, failed or cancelled, with the reason, and a short summary once the figures are ready. Without a report ID it gives the " +
        "newest report you can see. Members see their own reports and published ones; admins see all of the " +
        "company's. If it is still running, wait a little before asking again.",
      inputSchema: z.object({ reportId: z.uuid().optional().describe("The ID start_sales_report returned.") }).strict(),
      outputSchema: z.object({
        reportId: z.string(),
        state: z.enum(STATES),
        currentStep: z.string(),
        from: z.string(),
        to: z.string(),
        reason: z.string().nullable(),
        summary: summarySchema.nullable(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ reportId }) => {
      let row;
      try {
        row = await findReport(tenant, reportId ?? null);
      } catch (error) {
        console.error("Sales database error:", error instanceof Error ? error.message : error);
        return toolError(UNAVAILABLE);
      }
      if (!row) return toolError(NOT_FOUND);

      const { text, result } = await describeReport(row);
      return { content: [{ type: "text", text }], structuredContent: result };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve and publish a report (admins only)",
      description:
        "Approve a report that is awaiting_approval, so it is published and everyone in the company can read it. " +
        "Only company admins may call it. Show the user the report's figures and get their yes first. Publishing " +
        "happens a moment later: confirm it with get_report_status.",
      inputSchema: z
        .object({ reportId: z.uuid().describe("The ID of the report to publish."), confirmationToken })
        .strict(),
      outputSchema: z.object({ reportId: z.string(), approvalSent: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ reportId, confirmationToken: token }, ctx) => {
      const limited = await rateLimit(tenant);
      if (limited) return limited;
      if (tenant.role !== "admin") {
        return toolError(
          "Permission denied (403): only company admins can approve reports. Your role is member, so ask an admin of your company.",
        );
      }
      let row;
      try {
        row = await findReport(tenant, reportId);
      } catch (error) {
        console.error("Sales database error:", error instanceof Error ? error.message : error);
        return toolError(UNAVAILABLE);
      }
      if (!row) return toolError(NOT_FOUND);
      if (row.state !== "awaiting_approval") {
        return toolError(`That report is ${row.state}, not awaiting approval. Check it with get_report_status.`);
      }

      const ask = await confirmAction(tenant, ctx, {
        tool: "approve_report",
        args: { reportId },
        summary: `This publishes report ${reportId} to everyone in your company. It can't be unpublished.`,
        word: "PUBLISH",
        token,
      });
      if (ask) return ask;

      try {
        const run = await env.SALES_REPORT.get(reportId);
        await inSpan("workflow.sendEvent", { "report.id": reportId }, () => run.sendEvent({
          type: APPROVAL_EVENT,
          payload: { approverId: tenant.userId, requestId: tenant.requestId },
        }));
      } catch (error) {
        console.error("Approval could not be sent:", error instanceof Error ? error.message : error);
        return toolError("The approval could not be sent. Wait a moment, check get_report_status, then try again.");
      }
      const text = `Approval sent for report ${reportId}. Check get_report_status to confirm it was published.`;
      return { content: [{ type: "text", text }], structuredContent: { reportId, approvalSent: true } };
    },
  );
}
