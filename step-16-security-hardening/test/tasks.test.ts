// Sales reports as MCP tasks: the real task methods and the real Workflow,
// against the real Neon test database and the test D1.
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db";
import { CANCELLED, CONFIRMATION_EVENT, DECLINED, NO_ANSWER, REMOVED } from "../src/report-workflow";
import { REPORT_SQL } from "../src/reports";
import { CONFIRM_KEY, TASKS_EXTENSION } from "../src/tasks";
import type { TenantContext } from "../src/tenant";
import { stillWorking, viewFromResult } from "../widgets/task-status/data";
import { call, callTool, PROTOCOL_VERSION, signedInAs } from "./mcp-client";

const END = "2026-12-01";
const ADMINS = ["task-run", "task-large", "task-no", "task-gone", "task-late", "task-cancel", "task-own", "task-plain", "task-race"];
const MEMBERS = ["task-colleague"];

beforeAll(async () => {
  const now = new Date().toISOString();
  const user = `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`;
  const org = `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`;
  const member = `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, 'org-writer', ?, ?, ?)`;
  const people = [...ADMINS.map((id) => [id, "admin"]), ...MEMBERS.map((id) => [id, "member"])] as [string, string][];
  await env.DB.batch([
    env.DB.prepare(org).bind("org-writer", "Writer Co", "writer-co", now),
    ...people.flatMap(([id, role]) => [
      env.DB.prepare(user).bind(id, id, `${id}@example.test`, now, now),
      env.DB.prepare(member).bind(`m-${id}`, id, role, now),
    ]),
  ]);
});

function person(userId: string, orgId = "org-writer"): TenantContext {
  const role = MEMBERS.includes(userId) ? "member" : "admin";
  return { orgId, userId, role, tier: "shared", requestId: `test-${userId}` };
}

// One request from a client that declares the Tasks extension.
async function rpc(who: TenantContext, method: string, params: Record<string, unknown>, declare = true): Promise<any> {
  const name = (params.taskId ?? params.name) as string;
  const response = await signedInAs(who)(
    new Request("http://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL_VERSION,
        "mcp-method": method,
        "mcp-name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientInfo": { name: "step-16-tests", version: "0.16.0" },
            "io.modelcontextprotocol/clientCapabilities": declare ? { extensions: { [TASKS_EXTENSION]: {} } } : {},
          },
        },
      }),
    }),
  );
  const text = await response.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text);
}

async function startTask(who: TenantContext, args: Record<string, unknown> = { to: END }): Promise<string> {
  const body = await rpc(who, "tools/call", { name: "generate_sales_report", arguments: args });
  expect(body.result, JSON.stringify(body)).toMatchObject({ resultType: "task", status: "working", ttlMs: null });
  return body.result.taskId;
}

const get = async (who: TenantContext, taskId: string) => (await rpc(who, "tasks/get", { taskId })).result;

const waitFor = (who: TenantContext, taskId: string, status: string) =>
  vi.waitFor(async () => expect((await get(who, taskId)).status).toBe(status), { timeout: 30_000, interval: 250 });

const answer = (who: TenantContext, taskId: string, confirm: boolean) =>
  rpc(who, "tasks/update", { taskId, inputResponses: { [CONFIRM_KEY]: { action: "accept", content: { confirm } } } });

const LARGE = { from: "2025-01-01", to: END };

describe("a report as a task", () => {
  it("advertises the extension", async () => {
    const body = await call(signedInAs(person("task-run")), "server/discover", {});
    expect(body.result.capabilities.extensions).toHaveProperty([TASKS_EXTENSION]);
  });

  it("returns a task at once and completes with the report", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORT);
    const who = person("task-run");
    const taskId = await startTask(who);
    await waitFor(who, taskId, "completed");
    const task = await get(who, taskId);
    expect(task.resultType).toBe("complete");
    expect(task.result.structuredContent).toMatchObject({ reportId: taskId, state: "awaiting_approval" });
    expect(task.result.structuredContent.summary.orders).toBeGreaterThan(0);
    // Cancelling a finished task changes nothing.
    await rpc(who, "tasks/cancel", { taskId });
    expect((await get(who, taskId)).status).toBe("completed");
  });

  it("gives a client without tasks an ordinary result to follow with get_report_status", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORT);
    const who = person("task-plain");
    const large = await callTool(signedInAs(who), "generate_sales_report", LARGE);
    expect(large.content[0].text).toContain("Nothing was started");

    const result = await callTool(signedInAs(who), "generate_sales_report", { ...LARGE, confirm: true });
    const { reportId } = result.structuredContent;
    await vi.waitFor(
      async () => {
        const status = await callTool(signedInAs(who), "get_report_status", { reportId });
        expect(status.structuredContent.state).toBe("awaiting_approval");
      },
      { timeout: 30_000, interval: 250 },
    );
    const refused = await rpc(who, "tasks/get", { taskId: reportId }, false);
    expect(refused.error.code).toBe(-32021);
  });

  it("asks before building more than a year, and builds it once confirmed", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORT);
    const who = person("task-large");
    const taskId = await startTask(who, LARGE);
    await waitFor(who, taskId, "input_required");
    const form = (await get(who, taskId)).inputRequests[CONFIRM_KEY];
    expect(form).toMatchObject({ method: "elicitation/create", params: { mode: "form" } });
    expect(form.params.message).toMatch(/2025-01-01 to 2026-12-01, \d+ orders/);

    const ack = await answer(who, taskId, true);
    expect(ack.result, JSON.stringify(ack)).toMatchObject({ resultType: "complete" });
    await waitFor(who, taskId, "completed");
  });

  it("is cancelled when the person says no", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    const who = person("task-no");
    const taskId = await startTask(who, LARGE);
    await waitFor(who, taskId, "input_required");
    await answer(who, taskId, false);
    await (await runs.get())[0]!.waitForStatus("complete");
    expect(await get(who, taskId)).toMatchObject({ status: "cancelled", statusMessage: DECLINED });
  });

  it("is cancelled, not continued, when the person is removed while it waits", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    const who = person("task-gone");
    const taskId = await startTask(who, LARGE);
    await waitFor(who, taskId, "input_required");
    await env.DB.prepare("DELETE FROM member WHERE userId = 'task-gone'").run();
    // The stale answer of someone no longer in the company.
    await answer(who, taskId, true);
    await (await runs.get())[0]!.waitForStatus("complete");
    expect(await (await runs.get())[0]!.getOutput()).toEqual({ outcome: "cancelled", reason: REMOVED });
    expect(await get(person("task-own"), taskId)).toMatchObject({ status: "cancelled", statusMessage: REMOVED });
  });

  it("reads no orders when it was cancelled while the answer was on its way", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    const who = person("task-race");
    const taskId = await startTask(who, LARGE);
    await waitFor(who, taskId, "input_required");
    // The row is cancelled but the run is still alive, as when terminate fails.
    await forTenant(who, (db) => db.query(REPORT_SQL.cancel, [who.orgId, taskId, CANCELLED]));
    const run = await env.SALES_REPORT.get(taskId);
    await run.sendEvent({ type: CONFIRMATION_EVENT, payload: { userId: who.userId, accept: true } });
    await (await runs.get())[0]!.waitForStatus("complete");
    expect(await (await runs.get())[0]!.getOutput()).toEqual({ outcome: "cancelled", reason: CANCELLED });
  });

  it("is cancelled when nobody answers", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll((m) => m.forceEventTimeout({ name: "wait-for-confirmation" }));
    const who = person("task-late");
    const taskId = await startTask(who, LARGE);
    await (await runs.get())[0]!.waitForStatus("complete");
    expect(await get(who, taskId)).toMatchObject({ status: "cancelled", statusMessage: NO_ANSWER });
  });

  it("terminates the Workflow run when the task is cancelled", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    const who = person("task-cancel");
    const taskId = await startTask(who, LARGE);
    await waitFor(who, taskId, "input_required");
    expect((await rpc(who, "tasks/cancel", { taskId })).result).toMatchObject({ resultType: "complete" });
    await (await runs.get())[0]!.waitForStatus("terminated");
    expect((await get(who, taskId)).status).toBe("cancelled");
    const row = await forTenant(who, async (db) =>
      (await db.query("SELECT state, data FROM sales.reports WHERE org_id = $1 AND report_id = $2", [who.orgId, taskId])).rows[0],
    );
    expect(row).toEqual({ state: "cancelled", data: null });
  });

  it("refuses another company's task, and a colleague's, in every task method", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORT);
    const who = person("task-own");
    const taskId = await startTask(who, LARGE);
    await waitFor(who, taskId, "input_required");
    for (const stranger of [person("task-own", "org-b"), person("task-colleague")]) {
      for (const [method, extra] of [
        ["tasks/get", {}],
        ["tasks/cancel", {}],
        ["tasks/update", { inputResponses: { [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } } }],
      ] as const) {
        const body = await rpc(stranger, method, { taskId, ...extra });
        expect(body.error, `${stranger.orgId} ${stranger.userId} ${method}`).toMatchObject({ code: -32602 });
        expect(body.error.message).toContain("Task not found");
      }
    }
    expect((await get(who, taskId)).status).toBe("input_required");
    await rpc(who, "tasks/cancel", { taskId });
  });
});

describe("the report screen", () => {
  it("keeps asking only while the report is being built", () => {
    const started = viewFromResult({ structuredContent: { reportId: "r" } });
    expect(stillWorking(started)).toBe(true);
    expect(stillWorking(viewFromResult({ structuredContent: { reportId: "r", state: "awaiting_approval" } }))).toBe(false);
    expect(viewFromResult({ content: [{ type: "text", text: "Ask the user to confirm." }] })).toEqual({
      kind: "message",
      message: "Ask the user to confirm.",
    });
  });
});
