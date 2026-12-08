// Events: the outbox, the queue, the webhooks and polling, against the real
// Neon test database and the test D1. The queue is captured, so each test
// decides when a message arrives; outbound HTTP (DNS and the webhook
// receivers) is replaced by a fake that records what was sent.
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db";
import type { EventMessage } from "../src/event-delivery";
import { SWEEP_USER } from "../src/event-delivery";
import { EVENTS_EXTENSION } from "../src/event-tools";
import worker from "../src/index";
import { createOrder } from "../src/orders";
import { tenantObjectName, type TenantContext } from "../src/tenant";
import { privateAddress, sign, urlProblem } from "../src/webhooks";
import { call, callTool, signedInAs } from "./mcp-client";

// Several orders per test, each a few round trips to Neon.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const QUEUE = "learn-mcp-step-16-events";
const SECRET = `whsec_${btoa("0123456789abcdef0123456789abcdef")}`;
const HOOK = "https://hooks.example.com/stockroom";
const SUGAR = { product: "Sugar 1kg", quantity: 2 };
const ORDER = { customer: "Bilal Traders", items: [SUGAR] };

const A = ["ev-poll", "ev-hook", "ev-urls", "ev-dup", "ev-fail", "ev-gone", "ev-order", "ev-send", "ev-race", "ev-admin"];

beforeAll(async () => {
  const now = new Date().toISOString();
  const user = `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`;
  const org = `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`;
  const member = `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)`;
  await env.DB.batch([
    env.DB.prepare(org).bind("org-writer", "Writer Co", "writer-co", now),
    env.DB.prepare(org).bind("org-b", "B Co", "b-co", now),
    ...[...A.map((id) => [id, "org-writer"]), ["ev-other", "org-b"]].flatMap(([id, orgId]) => [
      env.DB.prepare(user).bind(id, id, `${id}@example.test`, now, now),
      env.DB.prepare(member).bind(`m-${id}`, orgId, id, now),
    ]),
  ]);
});

function person(userId: string, orgId = "org-writer"): TenantContext {
  return { orgId, userId, role: "admin", tier: "shared", requestId: `test-${userId}` };
}

// ---- The captured queue and the fake internet. ----

let queued: EventMessage[] = [];
let posts: { url: string; headers: Headers; body: string; redirect?: string }[] = [];
let answer = 200;

const posted = () => posts.filter((p) => !p.body.includes('"type":"verification"'));

beforeEach(() => {
  queued = [];
  posts = [];
  answer = 200;
  vi.spyOn(env.EVENTS_QUEUE, "send").mockImplementation(async (body) => {
    queued.push(structuredClone(body) as EventMessage);
    return {} as QueueSendResponse;
  });
  vi.spyOn(env.EVENTS_QUEUE, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages) queued.push(structuredClone(m.body) as EventMessage);
    return {} as QueueSendBatchResponse;
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "cloudflare-dns.com") {
      const name = url.searchParams.get("name")!;
      const address = name === "private.example.com" ? "10.0.0.8" : "93.184.216.34";
      return Response.json({ Answer: url.searchParams.get("type") === "A" ? [{ type: 1, data: address }] : [] });
    }
    const body = String(init?.body);
    posts.push({ url: url.href, headers: new Headers(init?.headers), body, redirect: init?.redirect });
    const message = JSON.parse(body);
    if (message.type === "verification") {
      return Response.json({ challenge: url.hostname === "silent.example.com" ? "no" : message.challenge });
    }
    return new Response(null, { status: answer });
  });
});

// Deliver messages the way the queue does: through the Worker's queue().
async function run(...bodies: unknown[]) {
  const batch = createMessageBatch(
    QUEUE,
    bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts: 1, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  return getQueueResult(batch, ctx);
}

// Everything now queued, then whatever that queued in turn.
async function drain() {
  while (queued.length > 0) await run(...queued.splice(0, 10));
}

const rows = (who: TenantContext, sql: string, params: unknown[] = []) =>
  forTenant(who, async (db) => (await db.query(sql, [who.orgId, ...params])).rows);

const eventCount = async (who: TenantContext) =>
  (await rows(who, "SELECT count(*)::int AS n FROM sales.event_outbox WHERE org_id = $1"))[0]!.n as number;

// Forget what earlier tests left waiting, so each test sees only its own.
const clearPending = () =>
  rows(person("ev-admin"), "UPDATE sales.event_outbox SET published_at = now() WHERE org_id = $1");

const subscribe = (who: TenantContext, url = HOOK, name = "order.created", secret = SECRET) =>
  call(signedInAs(who), "events/subscribe", { name, arguments: {}, delivery: { mode: "webhook", url, secret } });

const subscriptionsOf = (who: TenantContext) => env.USER_STATE.getByName(tenantObjectName(who)).subscriptions();

async function order(who: TenantContext) {
  const result = await callTool(signedInAs(who), "create_order", ORDER);
  expect(result.isError, result.content?.[0]?.text).toBeFalsy();
  return result.structuredContent as { orderNumber: string; orderTotal: string };
}

describe("what the server offers", () => {
  it("advertises the extension and lists two events with poll and webhook", async () => {
    const as = signedInAs(person("ev-admin"));
    const discovered = await call(as, "server/discover", {});
    expect(discovered.result.capabilities.extensions).toHaveProperty([EVENTS_EXTENSION]);
    const { events } = (await call(as, "events/list", {})).result;
    expect(events.map((e: any) => [e.name, e.delivery])).toEqual([
      ["order.created", ["poll", "webhook"]],
      ["sales.threshold_reached", ["poll", "webhook"]],
    ]);
  });
});

describe("the outbox", () => {
  it("records a small event with the order, and nothing when the order rolls back", async () => {
    const who = person("ev-order");
    const saved = await order(who);
    const { events } = (await callTool(signedInAs(who), "list_recent_events", { limit: 1 })).structuredContent;
    expect(events[0]).toMatchObject({
      name: "order.created",
      data: { orderNumber: saved.orderNumber, total: saved.orderTotal, customerName: "Bilal Traders" },
    });
    expect(Object.keys(events[0].data).sort()).toEqual(["customerName", "orderNumber", "total"]);

    const before = await eventCount(who);
    await expect(
      forTenant(who, async (db) => {
        await createOrder(db, who.orgId, { ...ORDER, orderDate: new Date().toISOString().slice(0, 10) });
        throw new Error("roll back");
      }),
    ).rejects.toThrow("roll back");
    expect(await eventCount(who)).toBe(before);
  });

  it("keeps the order and the event when the queue send fails, and sends it later", async () => {
    const who = person("ev-send");
    await clearPending();
    await subscribe(who, "https://hooks.example.com/send");
    vi.spyOn(env.EVENTS_QUEUE, "send").mockRejectedValueOnce(new Error("queue down"));
    await order(who);
    expect(queued).toEqual([]);

    // The hourly sweep asks every company to publish what is waiting.
    await worker.scheduled({} as ScheduledController, env);
    expect(queued).toContainEqual(expect.objectContaining({ kind: "publish", orgId: "org-writer", userId: SWEEP_USER }));
    await drain();
    expect(posted().filter((p) => p.url.endsWith("/send"))).toHaveLength(1);
  });

  it("raises the monthly target once, when it is reached", async () => {
    const who = person("ev-admin");
    const as = signedInAs(who);
    const reached = async () =>
      (await callTool(as, "list_recent_events", { name: "sales.threshold_reached" })).structuredContent.events;
    try {
      await callTool(as, "update_company_settings", { monthlyTarget: 9_000_000 });
      await order(who);
      expect(await reached()).toEqual([]);
      await callTool(as, "update_company_settings", { monthlyTarget: 1 });
      await order(who);
      await order(who);
      const events = await reached();
      expect(events).toHaveLength(1);
      expect(events[0].data).toMatchObject({ month: new Date().toISOString().slice(0, 7), threshold: "1.00" });
    } finally {
      await callTool(as, "update_company_settings", { monthlyTarget: 0 });
    }
  });
});

describe("subscribing a webhook", () => {
  it("refuses unsafe URLs, a weak secret and an endpoint that fails the challenge", async () => {
    const who = person("ev-urls");
    for (const url of [
      "http://hooks.example.com/x",
      "https://127.0.0.1/x",
      "https://2130706433/x",
      "https://[::1]/x",
      "https://localhost/x",
      "https://service.internal/x",
      "https://user:pass@hooks.example.com/x",
      "https://hooks.example.com:8443/x",
      "https://private.example.com/x",
    ]) {
      expect((await subscribe(who, url)).error?.code, url).toBe(-32602);
    }
    expect((await subscribe(who, HOOK, "order.created", "whsec_c2hvcnQ=")).error.code).toBe(-32602);
    expect((await subscribe(who, "https://silent.example.com/x")).error.code).toBe(-32027);
    expect((await subscribe(who, HOOK, "order.deleted")).error.code).toBe(-32023);
    expect(await subscriptionsOf(who)).toEqual([]);
    expect(urlProblem(HOOK)).toBeNull();
  });

  it("verifies once, refreshes instead of duplicating, and unsubscribes", async () => {
    const who = person("ev-hook");
    const first = (await subscribe(who)).result;
    const second = (await subscribe(who)).result;
    expect(second.id).toBe(first.id);
    expect(posts.filter((p) => p.body.includes("verification"))).toHaveLength(1);
    expect(await subscriptionsOf(who)).toHaveLength(1);
    await call(signedInAs(who), "events/unsubscribe", { name: "order.created", delivery: { url: HOOK } });
    expect(await subscriptionsOf(who)).toEqual([]);
  });
});

describe("addresses a webhook may not point at", () => {
  it("refuses private and special-purpose addresses, and allows public ones", () => {
    for (const address of [
      "127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "198.51.100.7", "203.0.113.9", "192.88.99.1",
      "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "2001::1", "2001:db8::1", "2002:a00:1::", "3fff::1",
    ]) {
      expect(privateAddress(address), address).toBe(true);
    }
    for (const address of ["1.1.1.1", "198.51.101.1", "2606:4700:4700::1111", "2001:4860:4860::8888"]) {
      expect(privateAddress(address), address).toBe(false);
    }
  });
});

describe("delivering", () => {
  it("sends a signed event once, however often the message arrives", async () => {
    const who = person("ev-dup");
    await clearPending();
    const { id } = (await subscribe(who, "https://hooks.example.com/dup")).result;
    await order(who);
    expect(posted()).toEqual([]); // create_order sends nothing itself

    await run(...queued.splice(0));
    const deliveries = queued.splice(0).filter((m) => m.kind === "deliver" && m.userId === "ev-dup");
    expect(deliveries).toHaveLength(1);
    await run(deliveries[0], deliveries[0]);
    expect(posted()).toHaveLength(1);

    const [sent] = posted();
    const webhookId = sent!.headers.get("webhook-id")!;
    const timestamp = Number(sent!.headers.get("webhook-timestamp"));
    expect(sent!.headers.get("webhook-signature")).toBe(await sign(SECRET, webhookId, timestamp, sent!.body));
    expect(sent!.headers.get("x-mcp-subscription-id")).toBe(id);
    expect(sent!.redirect).toBe("manual");
    expect(webhookId).not.toContain(JSON.parse(sent!.body).eventId.replace(/-/g, ""));
    expect(JSON.parse(sent!.body)).toMatchObject({ name: "order.created", eventId: expect.any(String) });
  });

  it("posts once when two consumers hold the same event at the same time", async () => {
    const who = person("ev-race");
    await clearPending();
    await subscribe(who, "https://hooks.example.com/race");
    await order(who);
    await run(...queued.splice(0));
    const delivery = queued.splice(0).find((m) => m.kind === "deliver" && m.userId === "ev-race")!;

    await Promise.all([run(delivery), run(delivery)]);
    expect(posted()).toHaveLength(1);
  });

  it("retries a failing endpoint with the same message id, and gives up on 410", async () => {
    const who = person("ev-fail");
    await clearPending();
    await subscribe(who, "https://hooks.example.com/fail");
    await order(who);
    await run(...queued.splice(0));
    const delivery = queued.splice(0).find((m) => m.kind === "deliver" && m.userId === "ev-fail")!;

    answer = 500;
    expect((await run(delivery)).retryMessages).toHaveLength(1);
    answer = 302;
    expect((await run(delivery)).retryMessages).toHaveLength(1);
    answer = 410;
    expect((await run(delivery)).retryMessages).toHaveLength(0);
    expect(new Set(posted().map((p) => p.headers.get("webhook-id"))).size).toBe(1);
  });

  it("sends nothing to someone removed after the event was queued", async () => {
    const who = person("ev-gone");
    await clearPending();
    await subscribe(who, "https://hooks.example.com/gone");
    await order(who);
    await run(...queued.splice(0));
    const delivery = queued.splice(0).find((m) => m.kind === "deliver" && m.userId === "ev-gone")!;
    await env.DB.prepare("DELETE FROM member WHERE userId = 'ev-gone'").run();
    await run(delivery);
    expect(posted()).toEqual([]);
    expect(await subscriptionsOf(who)).toEqual([]);
  });
});

describe("one company never gets another's events", () => {
  const other = person("ev-other", "org-b");

  it("does not deliver, list or poll across companies", async () => {
    await clearPending();
    await subscribe(other, "https://hooks.example.com/other-company");
    const as = signedInAs(other);
    const start = (await call(as, "events/poll", { name: "order.created", cursor: null })).result;
    const saved = await order(person("ev-admin"));
    await drain();
    expect(posted().filter((p) => p.url.endsWith("/other-company"))).toEqual([]);

    const polled = (await call(as, "events/poll", { name: "order.created", cursor: start.cursor })).result;
    const listed = (await callTool(as, "list_recent_events", {})).structuredContent;
    expect(polled.events).toEqual([]);
    expect(JSON.stringify(listed)).not.toContain(saved.orderNumber);
  });

  it("refuses a forged message naming another company's event", async () => {
    const [theirs] = await rows(
      person("ev-admin"),
      "SELECT event_id FROM sales.event_outbox WHERE org_id = $1 AND name = 'order.created' LIMIT 1",
    );
    const [sub] = await subscriptionsOf(other);
    await run({
      kind: "deliver",
      orgId: "org-b",
      userId: "ev-other",
      requestId: "forged",
      eventId: theirs!.event_id,
      name: "order.created",
      subscriptionId: sub!.id,
    });
    expect(posted()).toEqual([]);
  });

  afterAll(async () => {
    await env.USER_STATE.getByName(tenantObjectName(other)).unsubscribeAll();
  });
});

describe("polling", () => {
  it("starts from now, then returns new events page by page", async () => {
    const who = person("ev-poll");
    const as = signedInAs(who);
    const poll = async (cursor: string | null) =>
      (await call(as, "events/poll", { name: "order.created", cursor, maxEvents: 1 })).result;
    const start = await poll(null);
    expect(start.events).toEqual([]);
    const one = await order(who);
    const two = await order(who);
    const first = await poll(start.cursor);
    expect(first).toMatchObject({ hasMore: true, events: [{ data: { orderNumber: one.orderNumber } }] });
    const second = await poll(first.cursor);
    expect(second).toMatchObject({ hasMore: false, events: [{ data: { orderNumber: two.orderNumber } }] });
    expect((await poll(second.cursor)).events).toEqual([]);
    expect((await call(as, "events/poll", { name: "order.created", cursor: "nonsense" })).error.code).toBe(-32602);
  });
});
