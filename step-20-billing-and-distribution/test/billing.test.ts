// Step 20: plans, limits and payment, against the real test databases, a real
// Durable Object and the real webhook route. Only Stripe's API is stubbed.
// The companies here (org-bill-*) are used by no other file.
import { createExecutionContext, introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { companyPlan, usedThisMonth } from "../src/billing";
import { forTenant, withDb } from "../src/db";
import { consumeImports, STOPPED_PLAN } from "../src/import-consumer";
import worker from "../src/index";
import { REFUSED_PLAN } from "../src/report-workflow";
import { PLANS, PLAN_CODES, toolUnits, usagePeriod } from "../src/plans";
import { companyObjectName, type TenantContext } from "../src/tenant";
import { call, callOnce, callTool, signedInAs } from "./mcp-client";

const company = (name: string, role: TenantContext["role"] = "admin"): TenantContext => ({
  orgId: `org-bill-${name}`,
  userId: `bill-${name}-${role}`,
  role,
  tier: "shared",
  requestId: `bill-${name}`,
});

const setPlan = (who: TenantContext, plan: string) =>
  forTenant(who, (db) =>
    db.query(
      "INSERT INTO sales.company_plan (org_id, plan) VALUES ($1, $2) ON CONFLICT (org_id) DO UPDATE SET plan = $2",
      [who.orgId, plan],
    ),
  );

const fill = (who: TenantContext, units: number) =>
  env.COMPANY_USAGE.getByName(companyObjectName(who.orgId)).take(usagePeriod(), units, 1_000_000);

// ---- a pretend Stripe API ----

let sessions = 0;
const stripeCalls: { path: string; body: string }[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  stripeCalls.length = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "api.stripe.com") return realFetch(input, init);
    stripeCalls.push({ path: url.pathname, body: String(init?.body ?? "") });
    if (url.pathname.startsWith("/v1/products/")) return Response.json({ default_price: "price_test" });
    const id = `cs_test_${++sessions}_${crypto.randomUUID()}`;
    return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}` });
  });
});
afterEach(() => vi.restoreAllMocks());

// ---- a signed Stripe event, delivered to the real route ----

async function sign(payload: string, secret: string, time: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${time}.${payload}`)));
  return `t=${time},v1=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

interface Delivery {
  id: string;
  type: string;
  created: number;
  object: Record<string, unknown>;
  livemode?: boolean;
  secret?: string;
  time?: number;
}

async function deliver(event: Delivery): Promise<{ status: number; outcome: string }> {
  const payload = JSON.stringify({
    id: event.id,
    type: event.type,
    created: event.created,
    livemode: event.livemode ?? false,
    data: { object: event.object },
  });
  const time = event.time ?? Math.floor(Date.now() / 1000);
  const response = await worker.fetch!(
    new Request("http://localhost:8787/billing/webhook", {
      method: "POST",
      headers: { "stripe-signature": await sign(payload, event.secret ?? "whsec_test_not_a_real_secret", time) },
      body: payload,
    }) as Request<unknown, IncomingRequestCfProperties>,
    env,
    createExecutionContext(),
  );
  return { status: response.status, outcome: ((await response.json()) as { outcome: string }).outcome };
}

const paid = (id: string, sessionId: string, subscription: string, created: number, extra: object = {}): Delivery => ({
  id,
  type: "checkout.session.completed",
  created,
  object: { id: sessionId, subscription, payment_status: "paid", ...extra },
});

const ended = (id: string, subscription: string, created: number): Delivery => ({
  id,
  type: "customer.subscription.deleted",
  created,
  object: { id: subscription, status: "canceled" },
});

// The owner asks to upgrade; returns the session id the server recorded.
async function startCheckout(who: TenantContext, plan = "pro"): Promise<string> {
  const result = await callOnce(signedInAs(who), "upgrade_plan", { plan });
  const id = /pay\/(cs_test_\S+)/.exec(result.content[0].text)?.[1];
  expect(id, result.content[0].text).toBeDefined();
  return id!;
}

describe("the plans", () => {
  it("are the same in the code and in the database", async () => {
    const rows = await withDb("shared", async (db) =>
      (await db.query("SELECT code, name, price_usd, monthly_units FROM billing.plans")).rows,
    );
    expect(rows.sort((a, b) => a.price_usd - b.price_usd)).toEqual(
      PLAN_CODES.map((code) => ({
        code,
        name: PLANS[code].name,
        price_usd: PLANS[code].priceUsd,
        monthly_units: PLANS[code].monthlyUnits,
      })),
    );
  });

  it("price a long report far above a short one, and nothing for looking at the plan", () => {
    expect(toolUnits("generate_sales_report", {})).toBe(500);
    expect(toolUnits("generate_sales_report", { from: "2026-10-01", to: "2026-11-30" })).toBe(25);
    expect(toolUnits("get_my_plan")).toBe(0);
    expect(toolUnits("list_orders")).toBe(1);
  });
});

describe("limits", () => {
  it("20 calls at once on a Free company with 5 units left: exactly 5 run", async () => {
    const who = company("race");
    await fill(who, PLANS.free.monthlyUnits - 5);
    const results = await Promise.all(
      Array.from({ length: 20 }, () => callOnce(signedInAs(who), "list_orders", {})),
    );
    expect(results.filter((r) => !r.isError)).toHaveLength(5);
    expect(await usedThisMonth(who.orgId)).toBe(PLANS.free.monthlyUnits);
  });

  it("the refusal says what happened, when it resets and how to upgrade; get_my_plan still works", async () => {
    const who = company("full");
    await fill(who, PLANS.free.monthlyUnits);
    const refused = await callOnce(signedInAs(who), "list_orders", {});
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/used 20 of the 20 units in the Free plan/);
    expect(refused.content[0].text).toMatch(/starts again on \d{4}-\d{2}-01/);
    expect(refused.content[0].text).toContain("https://checkout.stripe.com/");
    const plan = await callOnce(signedInAs(who), "get_my_plan", {});
    expect(plan.structuredContent).toMatchObject({ plan: "free", used: 20, limit: 20, remaining: 0 });
  });

  it("one company's usage never touches another's", async () => {
    await fill(company("heavy"), PLANS.free.monthlyUnits);
    expect(await usedThisMonth(company("light").orgId)).toBe(0);
    expect((await callOnce(signedInAs(company("light")), "list_orders", {})).isError).toBeFalsy();
  });

  it("a Free company has no reports or imports, and the attempt costs nothing", async () => {
    const who = company("nobg");
    const result = await callOnce(signedInAs(who), "start_sales_report", {});
    expect(result.content[0].text).toMatch(/not part of the Free plan/);
    expect(await usedThisMonth(who.orgId)).toBe(0);
  });

  it("a refused call is not counted", async () => {
    const who = company("refund", "member");
    await callOnce(signedInAs(who), "upgrade_plan", { plan: "pro" });
    await callOnce(signedInAs(who), "list_orders", { from: "2026-13-45" });
    expect(await usedThisMonth(who.orgId)).toBe(0);
  });

  it("a report that would use a quarter of the month asks first, and saying nothing costs nothing", async () => {
    const who = company("costly");
    await setPlan(who, "pro");
    const asked = await callOnce(signedInAs(who), "start_sales_report", {});
    expect(asked.content[0].text).toMatch(/^Confirmation needed\./);
    expect(asked.content[0].text).toContain("500 of your company's 2000 units");
    expect(await usedThisMonth(who.orgId)).toBe(0);
  });
});

describe("upgrading", () => {
  it("is refused to a member: no session, no record", async () => {
    const result = await callOnce(signedInAs(company("member", "member")), "upgrade_plan", { plan: "pro" });
    expect(result.isError).toBe(true);
    expect(stripeCalls).toHaveLength(0);
  });

  it("records the session against the caller's company and sends Stripe no company id", async () => {
    const who = company("record");
    const sessionId = await startCheckout(who);
    const rows = await forTenant(who, async (db) =>
      (await db.query("SELECT plan, created_by FROM sales.checkout_sessions WHERE session_id = $1", [sessionId])).rows,
    );
    expect(rows).toEqual([{ plan: "pro", created_by: who.userId }]);
    expect(stripeCalls.map((c) => c.body).join()).not.toContain("org-bill");
  });

  it("a client with URL elicitation gets the link that way", async () => {
    const body = await call(
      signedInAs(company("url")),
      "tools/call",
      { name: "upgrade_plan", arguments: { plan: "team" } },
      { elicitation: { url: {} } },
    );
    expect(body.result.resultType).toBe("input_required");
    expect(body.result.inputRequests.pay.params).toMatchObject({ mode: "url" });
  });

  it("with upgrade links off there is no upgrade tool and no link, but the limit stays", async () => {
    const before = env.UPGRADE_LINKS;
    Object.assign(env, { UPGRADE_LINKS: "off" });
    try {
      const who = company("nolinks");
      await fill(who, PLANS.free.monthlyUnits);
      const listed = await call(signedInAs(who), "tools/list", {});
      expect(listed.result.tools.map((t: { name: string }) => t.name)).not.toContain("upgrade_plan");
      const refused = await callOnce(signedInAs(who), "list_orders", {});
      expect(refused.isError).toBe(true);
      expect(refused.content[0].text).not.toMatch(/https?:|upgrade/i);
    } finally {
      Object.assign(env, { UPGRADE_LINKS: before });
    }
  });
});

describe("the webhook", () => {
  const now = Math.floor(Date.now() / 1000);

  it("refuses a bad signature, an old one and a live event", async () => {
    const who = company("sig");
    const sessionId = await startCheckout(who);
    const event = paid("evt_sig", sessionId, "sub_sig", now);
    expect((await deliver({ ...event, secret: "whsec_wrong" })).status).toBe(400);
    expect((await deliver({ ...event, time: now - 3600 })).status).toBe(400);
    expect((await deliver({ ...event, livemode: true })).status).toBe(400);
    expect((await companyPlan(who)).plan).toBe("free");
  });

  it("A's session changes only A, even when its metadata names B", async () => {
    const a = company("meta-a");
    const b = company("meta-b");
    const sessionId = await startCheckout(a);
    const result = await deliver(
      paid("evt_meta", sessionId, "sub_meta", now, { metadata: { org_id: b.orgId }, client_reference_id: b.orgId }),
    );
    expect(result).toMatchObject({ status: 200, outcome: "plan is now pro" });
    expect((await companyPlan(a)).plan).toBe("pro");
    expect((await companyPlan(b)).plan).toBe("free");
  });

  it("an unknown session changes nothing, and nor does an unpaid one", async () => {
    const who = company("unpaid");
    const sessionId = await startCheckout(who);
    expect((await deliver(paid("evt_ghost", "cs_test_never_made", "sub_g", now))).outcome).toMatch(/unknown/);
    expect((await deliver(paid("evt_unpaid", sessionId, "sub_u", now, { payment_status: "unpaid" }))).outcome).toMatch(/not paid/);
    expect((await companyPlan(who)).plan).toBe("free");
  });

  it("the same event twice is applied once", async () => {
    const who = company("twice");
    const event = paid("evt_twice", await startCheckout(who), "sub_twice", now);
    expect((await deliver(event)).outcome).toBe("plan is now pro");
    await setPlan(who, "team");
    expect((await deliver(event)).outcome).toBe("already handled");
    expect((await companyPlan(who)).plan).toBe("team");
  });

  it("an older event arriving after a newer one doesn't undo it", async () => {
    const who = company("order");
    const pro = await startCheckout(who, "pro");
    expect((await deliver(paid("evt_new", pro, "sub_new", now))).outcome).toBe("plan is now pro");
    expect((await deliver(ended("evt_old", "sub_new", now - 100))).outcome).toMatch(/ignored/);
    expect((await companyPlan(who)).plan).toBe("pro");
    // The real cancellation, newer than the payment, does apply.
    expect((await deliver(ended("evt_cancel", "sub_new", now + 10))).outcome).toBe("plan is now free");
    // And the payment redelivered under a new id can't bring the plan back.
    expect((await deliver(paid("evt_replay", pro, "sub_new", now))).outcome).toMatch(/ignored/);
    expect((await companyPlan(who)).plan).toBe("free");
  });

  it("a payment from the same second as its cancellation can't bring the plan back", async () => {
    const who = company("tie");
    const sessionId = await startCheckout(who);
    expect((await deliver(paid("evt_tie_pay", sessionId, "sub_tie", now))).outcome).toBe("plan is now pro");
    // Same second: the time can't say which came first.
    expect((await deliver(ended("evt_tie_end", "sub_tie", now))).outcome).toBe("plan is now free");
    expect((await deliver(paid("evt_tie_again", sessionId, "sub_tie", now))).outcome).toBe(
      "ignored: that subscription has ended",
    );
    expect((await companyPlan(who)).plan).toBe("free");
  });

  it("a cancellation that arrives before its payment is asked for again", async () => {
    expect((await deliver(ended("evt_early", "sub_not_seen_yet", now))).status).toBe(503);
  });

  it("the lookup the webhook uses returns only a company id", async () => {
    const who = company("lookup");
    const sessionId = await startCheckout(who);
    const rows = await withDb("shared", async (db) => {
      const direct = (await db.query("SELECT * FROM sales.checkout_sessions")).rows;
      const lookup = (await db.query("SELECT billing.company_for_session($1) AS org", [sessionId])).rows;
      return { direct, lookup };
    });
    expect(rows).toEqual({ direct: [], lookup: [{ org: who.orgId }] });
  });
});

// A signed-in admin the queue consumer and the Workflow can look up in D1.
async function member(who: TenantContext, slug: string): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)").bind(who.orgId, slug, slug, now),
    env.DB.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`).bind(who.userId, slug, `${slug}@example.test`, now, now),
    env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)").bind(`m-${slug}`, who.orgId, who.userId, now),
  ]);
}

describe("cancelled while work is queued", () => {
  it("the import stops at the consumer and writes no order", async () => {
    const who = company("queued");
    await setPlan(who, "pro");
    await member(who, "bill-queued");
    const sent: unknown[] = [];
    vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
      for (const message of messages) sent.push(structuredClone(message.body));
      return {} as QueueSendBatchResponse;
    });
    const started = await callTool(signedInAs(who), "bulk_import_orders", {
      csv: "order_date,customer,product,quantity\n2025-03-01,Bilal Traders,Sugar 1kg,4",
    });
    expect(started.isError, started.content[0].text).toBeFalsy();
    expect(sent).toHaveLength(1);

    await setPlan(who, "free");
    const ack = vi.fn();
    await consumeImports(
      { queue: "learn-mcp-step-20-order-imports", messages: [{ id: "m1", body: sent[0], attempts: 1, ack, retry: vi.fn() }] } as unknown as MessageBatch,
      env,
    );
    expect(ack).toHaveBeenCalled();
    const after = await forTenant(who, async (db) => ({
      stopped: (await db.query("SELECT stopped_reason FROM sales.imports")).rows[0]?.stopped_reason,
      orders: (await db.query("SELECT count(*)::int AS n FROM sales.orders")).rows[0].n,
    }));
    expect(after).toEqual({ stopped: STOPPED_PLAN, orders: 0 });
  });

  it("a report cancelled while it waits for approval is not published", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    const who = company("approval");
    await setPlan(who, "pro");
    await member(who, "bill-approval");
    const started = await callTool(signedInAs(who), "start_sales_report", {});
    expect(started.isError, started.content[0].text).toBeFalsy();
    const reportId = started.structuredContent.reportId;
    await vi.waitFor(
      async () => {
        const status = await callOnce(signedInAs(who), "get_report_status", { reportId });
        expect(status.structuredContent.state).toBe("awaiting_approval");
      },
      { timeout: 30_000, interval: 250 },
    );
    await setPlan(who, "free");
    // The report's 500 units would stop the approval at the door; leave room for
    // it, so the check being tested is the Workflow's own, at publication.
    await env.COMPANY_USAGE.getByName(companyObjectName(who.orgId)).refund(usagePeriod(), 481);
    const approved = await callTool(signedInAs(who), "approve_report", { reportId });
    expect(approved.isError, approved.content[0].text).toBeFalsy();
    const run = (await runs.get())[0]!;
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ outcome: "refused", reason: REFUSED_PLAN });
    const state = await forTenant(who, async (db) =>
      (await db.query("SELECT state FROM sales.reports WHERE report_id = $1", [reportId])).rows[0].state,
    );
    expect(state).toBe("refused");
  });

  it("a report cancelled before it runs is refused by the Workflow", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    const who = company("report");
    await setPlan(who, "pro");
    await member(who, "bill-report");
    const create = env.SALES_REPORT.create.bind(env.SALES_REPORT);
    vi.spyOn(env.SALES_REPORT, "create").mockImplementation(async (options) => {
      await setPlan(who, "free");
      return create(options);
    });
    const started = await callTool(signedInAs(who), "start_sales_report", {});
    expect(started.isError, started.content[0].text).toBeFalsy();
    const run = (await runs.get())[0]!;
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ outcome: "refused", reason: REFUSED_PLAN });
  });
});
