// Sales reports: the tools and the real Workflow, against the real Neon test
// database and the test D1. Reports are built from org-writer's orders.
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db";
import { EXPIRED, FAILED, REFUSED_APPROVER, REFUSED_STARTER } from "../src/report-workflow";
import { emptyTotals, finishReport, mergeTotals, readPage, yearEnding } from "../src/reports";
import type { TenantContext } from "../src/tenant";
import { callTool, signedInAs } from "./mcp-client";

const END = "2026-12-01";
// Each test's own people of org-writer, in D1 as the Workflow looks them up.
const ADMINS = ["rep-run", "rep-retry", "rep-demoted", "rep-boss", "rep-gone", "rep-expire", "rep-other", "rep-fail"];
const MEMBERS = ["rep-starter", "rep-member", "rep-colleague"];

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

afterEach(() => vi.restoreAllMocks());

function person(userId: string, orgId = "org-writer"): TenantContext {
  const role = MEMBERS.includes(userId) ? "member" : "admin";
  return { orgId, userId, role, tier: "shared", requestId: `test-${userId}` };
}

const tool = (who: TenantContext, name: string, args: Record<string, unknown>) => callTool(signedInAs(who), name, args);

async function start(who: TenantContext): Promise<string> {
  const result = await tool(who, "start_sales_report", { endDate: END });
  expect(result.isError, result.content?.[0]?.text).toBeFalsy();
  return result.structuredContent.reportId;
}

const statusOf = async (who: TenantContext, reportId: string) =>
  (await tool(who, "get_report_status", { reportId })).structuredContent;

const waitForState = (who: TenantContext, reportId: string, state: string) =>
  vi.waitFor(async () => expect((await statusOf(who, reportId)).state).toBe(state), { timeout: 30_000, interval: 250 });

const approvedBy = (reportId: string) =>
  forTenant({ orgId: "org-writer", tier: "shared" }, async (db) => {
    const sql = "SELECT approved_by, published_at FROM sales.reports WHERE org_id = $1 AND report_id = $2";
    return (await db.query(sql, ["org-writer", reportId])).rows[0];
  });

// Runs `change` after the approval tool has accepted, before the event arrives.
function beforeApprovalArrives(change: () => Promise<unknown>) {
  const get = env.SALES_REPORT.get.bind(env.SALES_REPORT);
  vi.spyOn(env.SALES_REPORT, "get").mockImplementation(async (id) => {
    const run = await get(id);
    return {
      status: () => run.status(),
      sendEvent: async (event: { type: string; payload: unknown }) => {
        await change();
        await run.sendEvent(event);
      },
    } as unknown as WorkflowInstance;
  });
}

describe("the arithmetic", () => {
  it("adds up the same whatever the page size", async () => {
    const period = yearEnding(END);
    expect(period.from).toBe("2025-12-02");
    const build = (limit: number) =>
      forTenant({ orgId: "org-a", tier: "shared" }, async (db) => {
        const totals = emptyTotals();
        let after: { date: string; orderId: number } | null = { date: period.from, orderId: 0 };
        let pages = 0;
        while (after) {
          const part: Awaited<ReturnType<typeof readPage>> = await readPage(
            db, "org-a", period.to, 2147483647, after, limit,
          );
          mergeTotals(totals, part.totals);
          after = part.next;
          pages++;
        }
        return { report: finishReport(totals), pages };
      });
    const small = await build(3);
    const big = await build(500);
    expect(small.pages).toBeGreaterThan(1);
    expect(big.pages).toBe(1);
    expect(small.report).toEqual(big.report);
    // A page that holds exactly the last orders asks for no further page.
    expect((await build(big.report.orders)).pages).toBe(1);
    expect((await build(big.report.orders - 1)).pages).toBe(2);

    const expected = await forTenant({ orgId: "org-a", tier: "shared" }, async (db) => {
      const sql = `SELECT count(DISTINCT o.order_id)::int AS orders, sum(i.quantity * i.unit_price)::text AS revenue
        FROM sales.orders o JOIN sales.order_items i USING (org_id, order_id)
        WHERE o.org_id = $1 AND o.order_date BETWEEN $2 AND $3`;
      return (await db.query(sql, ["org-a", period.from, period.to])).rows[0];
    });
    expect(big.report).toMatchObject(expected);
  });
});

describe("a report run", () => {
  it("returns an id at once, waits for approval, then publishes", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    const who = person("rep-run");
    const reportId = await start(who);
    await waitForState(who, reportId, "awaiting_approval");
    const ready = await statusOf(who, reportId);
    expect(ready.currentStep).toBe("wait-for-approval");
    expect(ready.summary.orders).toBeGreaterThan(0);
    expect(ready.summary.topProducts.length).toBeGreaterThan(0);

    const approval = await tool(who, "approve_report", { reportId });
    expect(approval.isError, approval.content[0].text).toBeFalsy();
    await (await runs.get())[0]!.waitForStatus("complete");
    expect(await (await runs.get())[0]!.getOutput()).toEqual({ outcome: "published" });
    expect((await statusOf(who, reportId)).state).toBe("published");
    expect(await approvedBy(reportId)).toMatchObject({ approved_by: "rep-run" });

    // Published reports are the company's; approving again does nothing.
    expect((await statusOf(person("rep-colleague"), reportId)).state).toBe("published");
    expect((await tool(who, "approve_report", { reportId })).content[0].text).toContain("not awaiting approval");
  });

  it("repeats only a step that failed", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read-orders-page-1" }, new Error("database dropped"), 2);
    });
    const who = person("rep-retry");
    const reportId = await start(who);
    await waitForState(who, reportId, "awaiting_approval");
    expect((await statusOf(who, reportId)).summary.orders).toBeGreaterThan(0);
  });

  it("says failed, and at which step, when a step keeps failing", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "save-report" }, new Error("database gone"));
    });
    const who = person("rep-fail");
    const reportId = await start(who);
    await (await runs.get())[0]!.waitForStatus("errored");
    expect(await statusOf(who, reportId)).toMatchObject({ state: "failed", summary: null });
  });

  it("shows a run that was never created as failed, once it is old enough", async () => {
    const who = person("rep-fail");
    const insert = (reportId: string, age: string) =>
      forTenant(who, (db) =>
        db.query(
          `INSERT INTO sales.reports (org_id, report_id, created_by, period_from, period_to, created_at)
           VALUES ($1, $2, $3, '2026-01-01', '2026-12-01', now() - $4::interval)`,
          [who.orgId, reportId, who.userId, age],
        ),
      );
    const old = crypto.randomUUID();
    const fresh = crypto.randomUUID();
    await insert(old, "1 hour");
    await insert(fresh, "1 second");
    expect(await statusOf(who, old)).toMatchObject({ state: "failed", reason: FAILED });
    expect((await statusOf(who, fresh)).state).toBe("running");
  });

  it("calls a bad approval event a failure, not an expiry", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.mockEvent({ type: "report-approval", payload: { nonsense: true } });
    });
    const who = person("rep-expire");
    const reportId = await start(who);
    await (await runs.get())[0]!.waitForStatus("errored");
    expect((await statusOf(who, reportId)).state).toBe("failed");
  });

  it("is not published when the approver is demoted between approval and publish", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    const starter = person("rep-starter");
    const approver = person("rep-demoted");
    const reportId = await start(starter);
    await waitForState(starter, reportId, "awaiting_approval");

    beforeApprovalArrives(() => env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = 'rep-demoted'").run());
    const approval = await tool(approver, "approve_report", { reportId });
    expect(approval.isError, approval.content[0].text).toBeFalsy();

    await (await runs.get())[0]!.waitForStatus("complete");
    vi.restoreAllMocks();
    expect(await statusOf(starter, reportId)).toMatchObject({ state: "refused", reason: REFUSED_APPROVER });
    expect(await approvedBy(reportId)).toEqual({ approved_by: null, published_at: null });
  });

  it("is not published when the starter is removed before publishing", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    const starter = person("rep-gone");
    const boss = person("rep-boss");
    const reportId = await start(starter);
    await waitForState(boss, reportId, "awaiting_approval");
    await env.DB.prepare("DELETE FROM member WHERE userId = 'rep-gone'").run();
    await tool(boss, "approve_report", { reportId });
    await (await runs.get())[0]!.waitForStatus("complete");
    expect(await statusOf(boss, reportId)).toMatchObject({ state: "refused", reason: REFUSED_STARTER });
  });

  it("expires when nobody approves in time", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll((m) => m.forceEventTimeout({ name: "wait-for-approval" }));
    const who = person("rep-expire");
    const reportId = await start(who);
    await (await runs.get())[0]!.waitForStatus("complete");
    expect(await statusOf(who, reportId)).toMatchObject({ state: "expired", reason: EXPIRED });
  });

  it("keeps a report from other companies and from colleagues until it is published", async () => {
    await using _runs = await introspectWorkflow(env.SALES_REPORT);
    const who = person("rep-other");
    const reportId = await start(who);
    await waitForState(who, reportId, "awaiting_approval");

    const otherCompany = person("rep-other", "org-b");
    for (const [stranger, name] of [
      [otherCompany, "get_report_status"],
      [otherCompany, "approve_report"],
      [person("rep-colleague"), "get_report_status"],
    ] as const) {
      const result = await tool(stranger, name, { reportId });
      expect(result.isError, `${stranger.userId} ${name}`).toBe(true);
      expect(result.content[0].text).toContain("No such report");
    }
    expect((await tool(person("rep-member"), "approve_report", { reportId })).content[0].text).toContain("403");
    expect((await statusOf(who, reportId)).state).toBe("awaiting_approval");
  });

  it("does nothing for parameters that name another company or user", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll((m) => m.disableRetryDelays());
    const reportId = "00000000-0000-4000-8000-0000000000aa"; // org-a's seeded report
    await env.SALES_REPORT.create({ params: { orgId: "org-b", userId: "test-seed", requestId: "forged", reportId } });
    await (await runs.get())[0]!.waitForStatus("errored");
    const seeded = await forTenant({ orgId: "org-a", tier: "shared" }, async (db) =>
      (await db.query("SELECT state FROM sales.reports WHERE org_id = $1 AND report_id = $2", ["org-a", reportId])).rows[0],
    );
    expect(seeded).toEqual({ state: "running" });
  });
});
