// The sales report as an MCP task (extension io.modelcontextprotocol/tasks).
//
// Nothing new is stored: the task id is the report id, which is also the
// Workflow instance id, and the task's status is read from the report's row.
// So any copy of the Worker can answer for any task. Every task method checks
// the caller's company, and a task you may not see is "not found".
//
// The task is the building of the report. Once the figures are ready the task
// is completed; publishing them is step 13's separate admin approval.
import { confirmationToken } from "./confirm";
import { errorClass, inSpan } from "./observe";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { ProtocolError, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { CONFIRMATION_NEEDED, requireWrite } from "./guard";
import { rateLimit } from "./draft-tools";
import { describeReport, findReport, startReport, toolError, UNAVAILABLE, type StatusRow } from "./report-tools";
import { CANCELLED, CONFIRMATION_EVENT } from "./report-workflow";
import { REPORT_SQL, yearEnding } from "./reports";
import type { TenantContext } from "./tenant";
import { TASK_STATUS_URI } from "./widgets";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
export const CONFIRM_KEY = "confirm-large-report";
export const MAX_YEARS = 5;
const POLL_MS = 3000;

// JSON-RPC codes the extension names.
const INVALID_PARAMS = -32602;
const MISSING_CAPABILITY = -32021;

const notFound = () => new ProtocolError(INVALID_PARAMS, "Failed to retrieve task: Task not found");

// Declared per request: there is no session to remember it from.
export function declaresTasks(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.["io.modelcontextprotocol/clientCapabilities"] as
    | { extensions?: Record<string, unknown> }
    | undefined;
  return Boolean(capabilities?.extensions?.[TASKS_EXTENSION]);
}

function requireTasks(ctx: ServerContext): void {
  if (!declaresTasks(ctx)) {
    throw new ProtocolError(MISSING_CAPABILITY, "Missing required client capability", {
      requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } },
    });
  }
}

const progress = (step: string): string => {
  const page = /^read-orders-page-(\d+)$/.exec(step);
  if (page) return `Reading orders, page ${page[1]}.`;
  return step === "queued" ? "Waiting to start." : step === "check-request" ? "Checking the request." : "Adding up totals.";
};

async function load(tenant: TenantContext, taskId: string): Promise<StatusRow> {
  if (!z.uuid().safeParse(taskId).success) throw notFound();
  const row = await findReport(tenant, taskId).catch((error: unknown) => {
    console.error("Sales database error:", errorClass(error));
    throw new ProtocolError(-32603, UNAVAILABLE);
  });
  if (!row) throw notFound();
  return row;
}

// The elicitation form a large report waits on.
async function confirmationRequest(tenant: TenantContext, row: StatusRow) {
  const { orders } = (
    await forTenant(tenant, (db) =>
      db.query<{ orders: number }>(REPORT_SQL.count, [tenant.orgId, row.period_from, row.period_to]),
    )
  ).rows[0]!;
  return {
    method: "elicitation/create",
    params: {
      mode: "form",
      message:
        `This report covers more than a year: ${row.period_from} to ${row.period_to}, ${orders} orders so far. ` +
        "Build it?",
      requestedSchema: {
        type: "object",
        properties: { confirm: { type: "boolean", title: "Build this report" } },
        required: ["confirm"],
      },
    },
  };
}

// The task's status, mapped from the report.
async function taskFor(tenant: TenantContext, row: StatusRow) {
  const { text, result } = await describeReport(row);
  const task = {
    taskId: row.report_id,
    createdAt: new Date(row.created_at).toISOString(),
    lastUpdatedAt: new Date(row.updated_at).toISOString(),
    ttlMs: null,
    pollIntervalMs: POLL_MS,
  };
  // Figures exist: the work this task stands for is done, and stays done.
  if (row.data) {
    return {
      ...task,
      status: "completed",
      result: { resultType: "complete", content: [{ type: "text", text }], structuredContent: result },
    };
  }
  if (result.state === "awaiting_confirmation") {
    // Only the person who asked is asked back.
    if (row.created_by !== tenant.userId) {
      return { ...task, status: "working", statusMessage: "Waiting for the person who asked to confirm." };
    }
    return {
      ...task,
      status: "input_required",
      statusMessage: "Waiting for your confirmation.",
      inputRequests: { [CONFIRM_KEY]: await confirmationRequest(tenant, row) },
    };
  }
  if (result.state === "running") return { ...task, status: "working", statusMessage: progress(row.current_step) };
  if (result.state === "cancelled" || result.state === "refused") {
    return { ...task, status: "cancelled", statusMessage: result.reason ?? CANCELLED };
  }
  const message = result.reason ?? "The report could not be built.";
  return { ...task, status: "failed", statusMessage: message, error: { code: -32603, message } };
}

// The starter, or a company admin, may stop a run.
const mayChange = (tenant: TenantContext, row: StatusRow) =>
  row.created_by === tenant.userId || tenant.role === "admin";

async function limit(tenant: TenantContext): Promise<void> {
  const limited = await rateLimit(tenant);
  if (limited) throw new ProtocolError(-32600, limited.content[0]!.text);
}

const taskParams = z.object({ taskId: z.string().max(100) });
const answerSchema = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.record(z.string(), z.unknown()).optional(),
});

export function registerTasks(server: McpServer, tenant: TenantContext): void {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });

  server.server.setRequestHandler("tasks/get", { params: taskParams }, async ({ taskId }, ctx) => {
    requireTasks(ctx);
    return taskFor(tenant, await load(tenant, taskId));
  });

  server.server.setRequestHandler("tasks/cancel", { params: taskParams }, async ({ taskId }, ctx) => {
    requireWrite(ctx);
    requireTasks(ctx);
    const row = await load(tenant, taskId);
    if (!mayChange(tenant, row)) throw notFound();
    await limit(tenant);
    // The row first: a step still running then finds nothing to write to.
    const cancelled = await forTenant(tenant, (db) =>
      db.query(REPORT_SQL.cancel, [tenant.orgId, row.report_id, CANCELLED]),
    );
    // A finished task stays as it is. Cancelling an already cancelled one tries
    // the termination again, in case it failed the first time.
    if (cancelled.rowCount || row.state === "cancelled") {
      try {
        await inSpan("workflow.terminate", { "report.id": row.report_id }, async () =>
          (await env.SALES_REPORT.get(row.report_id)).terminate(),
        );
      } catch (error) {
        console.error("Workflow could not be terminated:", errorClass(error));
      }
    }
    return {};
  });

  server.server.setRequestHandler("tasks/update", { params: taskParams }, async ({ taskId }, ctx) => {
    requireWrite(ctx);
    requireTasks(ctx);
    const row = await load(tenant, taskId);
    // Only the person who asked may answer: same company (the row) and user.
    if (row.created_by !== tenant.userId) throw notFound();
    // The SDK takes inputResponses out of the params and hands them over here.
    const answer = answerSchema.safeParse(ctx.mcpReq.inputResponses?.[CONFIRM_KEY]).data;
    // Unknown keys and late answers are ignored, as the extension asks.
    if (!answer || row.state !== "awaiting_confirmation") return {};
    await limit(tenant);
    const accept = answer.action === "accept" && answer.content?.confirm === true;
    const run = await env.SALES_REPORT.get(row.report_id);
    await inSpan("workflow.sendEvent", { "report.id": row.report_id }, () => run.sendEvent({
      type: CONFIRMATION_EVENT,
      payload: { userId: tenant.userId, accept },
    }));
    return {};
  });

  registerAppTool(
    server,
    "generate_sales_report",
    {
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
      title: "Generate a sales report",
      description:
        "Build a report of your company's sales: totals by month, product and customer. It runs in the background. " +
        "A client with MCP tasks gets a task to follow; any other client gets a report ID for get_report_status. " +
        "Default: the last 12 months. A longer period (up to 5 years) must be confirmed by the user: a client with " +
        "tasks asks them itself; otherwise ask the user, then call again with confirm set to true. The finished " +
        "report waits for an admin's approve_report before it is published. Each call starts a new report, so " +
        "don't call it again to check progress. A screen shows the progress: don't repeat what it shows.",
      inputSchema: z
        .object({
          from: z.iso.date().optional().describe("First day (YYYY-MM-DD). Default: a year before `to`."),
          to: z.iso.date().optional().describe("Last day (YYYY-MM-DD). Default: today. Can't be in the future."),
          confirm: z
            .boolean()
            .optional()
            .describe("True only after the user has agreed to a report longer than a year."),
          confirmationToken,
        })
        .strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ from, to, confirm }, ctx) => {
      const limited = await rateLimit(tenant);
      if (limited) return limited;
      const today = new Date().toISOString().slice(0, 10); // UTC
      const end = to ?? today;
      const oneYear = yearEnding(end);
      const period = { from: from ?? oneYear.from, to: end };
      if (end > today) return toolError(`The end date ${end} is in the future (today is ${today}).`);
      if (period.from > period.to) return toolError("The period is empty: from is after to.");
      const earliest = `${Number(end.slice(0, 4)) - MAX_YEARS}${end.slice(4)}`;
      if (period.from < earliest) return toolError(`A report covers at most ${MAX_YEARS} years.`);

      const large = period.from < oneYear.from;
      const tasks = declaresTasks(ctx);
      if (large && !tasks && confirm !== true) {
        const text =
          `${CONFIRMATION_NEEDED} A report from ${period.from} to ${period.to} covers more than a year. Nothing was ` +
          "started. Ask the user " +
          "to confirm, then call generate_sales_report again with the same dates and confirm set to true.";
        return { content: [{ type: "text" as const, text }] };
      }

      const started = await startReport(tenant, period, large && tasks);
      if ("error" in started) return toolError(started.error);
      const { reportId } = started;
      if (tasks) {
        const now = new Date().toISOString();
        // A task result in place of a tool result; the type only knows the latter.
        return {
          resultType: "task",
          taskId: reportId,
          status: "working",
          statusMessage: "Waiting to start.",
          createdAt: now,
          lastUpdatedAt: now,
          ttlMs: null,
          pollIntervalMs: POLL_MS,
        } as unknown as { content: [] };
      }
      const text =
        `Report ${reportId} started for ${period.from} to ${period.to}. ` +
        "Call get_report_status with this report ID to follow it.";
      return { content: [{ type: "text" as const, text }], structuredContent: { reportId, ...period } };
    },
  );
}
