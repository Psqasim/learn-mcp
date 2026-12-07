// Bulk imports: the tools, the queue consumer and the dead-letter consumer,
// against the real Neon test database and the test D1. Writes go to
// org-writer. The queue's sendBatch is captured instead of delivered, so each test
// decides when (and how often) a message arrives.
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db";
import { GAVE_UP, STOPPED_NOT_ALLOWED } from "../src/import-consumer";
import { parseCsvLine, splitCsv, type ImportMessage } from "../src/imports";
import worker from "../src/index";
import type { TenantContext } from "../src/tenant";
import { callTool, signedInAs } from "./mcp-client";

const QUEUE = "learn-mcp-step-12-order-imports";
const DLQ = `${QUEUE}-dlq`;
const HEADER = "order_date,customer,product,quantity";
const GOOD = "2025-03-01,Bilal Traders,Sugar 1kg,4";

const sent: ImportMessage[] = [];
beforeEach(() => {
  sent.length = 0;
  vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
    for (const message of messages) sent.push(structuredClone(message.body) as ImportMessage);
    return {} as QueueSendBatchResponse;
  });
});

// Each test's own admin of org-writer, in D1 as the consumer will look them up.
const ADMINS = ["imp-start", "imp-run", "imp-removed", "imp-demoted", "imp-forged", "imp-other", "imp-dlq", "imp-retry", "imp-twice", "imp-stopped", "imp-nosend"];
beforeAll(async () => {
  const now = new Date().toISOString();
  const user = `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`;
  const org = `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`;
  const member = `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, 'org-writer', ?, 'admin', ?)`;
  await env.DB.batch([
    env.DB.prepare(org).bind("org-writer", "Writer Co", "writer-co", now),
    ...ADMINS.flatMap((id) => [
      env.DB.prepare(user).bind(id, id, `${id}@example.test`, now, now),
      env.DB.prepare(member).bind(`m-${id}`, id, now),
    ]),
  ]);
});

function person(userId: string, orgId = "org-writer", role: TenantContext["role"] = "admin"): TenantContext {
  return { orgId, userId, role, tier: "shared", requestId: `test-${userId}` };
}

async function startImport(who: TenantContext, lines: string[]) {
  const result = await callTool(signedInAs(who), "bulk_import_orders", { csv: [HEADER, ...lines].join("\n") });
  expect(result.isError, result.content?.[0]?.text).toBeFalsy();
  return result.structuredContent.importId as string;
}

const statusOf = async (who: TenantContext, importId: string) =>
  (await callTool(signedInAs(who), "get_import_status", { importId })).structuredContent;

const orderCount = async (who: TenantContext) =>
  (await callTool(signedInAs(who), "list_orders", { limit: 1 })).structuredContent.totals.orders as number;

// Deliver messages the way the queue does: through the Worker's queue().
async function deliver(queue: string, ...bodies: unknown[]) {
  const batch = createMessageBatch(
    queue,
    bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts: 1, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  return getQueueResult(batch, ctx);
}

describe("reading the CSV", () => {
  it("handles quoted fields, and refuses a quote that never closes", () => {
    expect(parseCsvLine('2025-01-01,"Khan, Sons","6"" Pipe",2')).toEqual(["2025-01-01", "Khan, Sons", '6" Pipe', "2"]);
    expect(parseCsvLine('2025-01-01,"Khan,2')).toBeNull();
  });

  it("checks the header and the size before anything is recorded", () => {
    expect(splitCsv("date,customer,product,quantity\n" + GOOD).ok).toBe(false);
    expect(splitCsv(HEADER).ok).toBe(false);
    expect(splitCsv([HEADER, ...Array(1001).fill(GOOD)].join("\n")).ok).toBe(false);
    expect(splitCsv(`﻿${HEADER},unit_price\r\n\r\n${GOOD},150\r\n`)).toEqual({
      ok: true,
      rows: [{ row: 3, line: `${GOOD},150` }],
    });
  });
});

describe("bulk_import_orders", () => {
  it("is for admins only and queues nothing for a member", async () => {
    const member = person("imp-member", "org-writer", "member");
    const result = await callTool(signedInAs(member), "bulk_import_orders", { csv: `${HEADER}\n${GOOD}` });
    expect(result.content[0].text).toContain("only company admins");
    expect(sent).toEqual([]);
  });

  it("answers at once and queues batches of 50, each with the tenant envelope", async () => {
    const who = person("imp-start");
    const importId = await startImport(who, Array(60).fill(GOOD));
    expect(sent.map((m) => m.rows.length)).toEqual([50, 10]);
    for (const message of sent) {
      expect(message).toMatchObject({ orgId: "org-writer", userId: "imp-start", requestId: who.requestId, importId });
    }
    expect(await statusOf(who, importId)).toMatchObject({ state: "queued", totalRows: 60, imported: 0 });
  });
});

describe("the queue consumer", () => {
  it("imports the good rows, reports the bad ones, and a second delivery changes nothing", async () => {
    const who = person("imp-run");
    const before = await orderCount(who);
    const importId = await startImport(who, [
      GOOD,
      "2025-03-02,Bilal Traders,Golden Apples,1",
      "01/03/2025,Bilal Traders,Sugar 1kg,1",
      "2025-03-03,Zeta Only-B Store,Sugar 1kg,1",
      "2025-03-04,south@twin-mart.example,basmati rice 5kg,2",
    ]);

    const first = await deliver(QUEUE, sent[0]);
    expect(first.explicitAcks).toEqual(["m0"]);
    const status = await statusOf(who, importId);
    expect(status).toMatchObject({ state: "finished", imported: 2, failed: 3 });
    expect(status.failures.map((f: any) => f.row)).toEqual([3, 4, 5]);
    expect(status.failures[2].reason).toBe('No customer named "Zeta Only-B Store" in your company.');
    expect(await orderCount(who)).toBe(before + 2);

    await deliver(QUEUE, sent[0], sent[0]);
    expect(await orderCount(who)).toBe(before + 2);
    expect(await statusOf(who, importId)).toMatchObject({ imported: 2, failed: 3 });
  });

  for (const [what, userId, sql] of [
    ["removed from the company", "imp-removed", "DELETE FROM member WHERE userId = ?"],
    ["demoted to member", "imp-demoted", "UPDATE member SET role = 'member' WHERE userId = ?"],
  ] as const) {
    it(`stops when the person who started it is ${what} mid-import`, async () => {
      const who = person(userId);
      const before = await orderCount(who);
      const importId = await startImport(who, [GOOD, GOOD, GOOD, GOOD]);
      const whole = sent[0]!;
      const half = (from: number) => ({ ...whole, rows: whole.rows.slice(from, from + 2) });

      await deliver(QUEUE, half(0));
      await env.DB.prepare(sql).bind(userId).run();
      const second = await deliver(QUEUE, half(2));

      expect(second.explicitAcks).toEqual(["m0"]);
      expect(await orderCount(who)).toBe(before + 2);
      expect(await statusOf(who, importId)).toMatchObject({
        state: "stopped",
        imported: 2,
        stoppedReason: STOPPED_NOT_ALLOWED,
      });
    });
  }

  it("writes nothing for a message whose envelope names another company or user", async () => {
    const who = person("imp-forged");
    const importId = await startImport(who, [GOOD]);
    const before = await orderCount(who);
    const other = await orderCount(person("imp-b", "org-b"));

    await deliver(QUEUE, { ...sent[0]!, orgId: "org-b" }, { ...sent[0]!, userId: "imp-other" });
    await deliver(DLQ, { ...sent[0]!, orgId: "org-b" });

    expect(await orderCount(who)).toBe(before);
    expect(await orderCount(person("imp-b", "org-b"))).toBe(other);
    expect(await statusOf(who, importId)).toMatchObject({ state: "queued", imported: 0, failed: 0 });
  });

  it("shows an import only to the person who started it", async () => {
    const importId = await startImport(person("imp-other"), [GOOD]);
    for (const stranger of [person("imp-run"), person("imp-other", "org-b")]) {
      const result = await callTool(signedInAs(stranger), "get_import_status", { importId });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("No such import of yours");
    }
  });

  it("asks for a retry when the lookup fails, and drops a message it can't read", async () => {
    await startImport(person("imp-retry"), [GOOD]);
    const broken = {
      ...env,
      DB: {
        prepare() {
          throw new Error("D1 is unreachable");
        },
      },
    } as unknown as Env;
    const batch = createMessageBatch(QUEUE, [{ id: "r", timestamp: new Date(), attempts: 1, body: sent[0] }]);
    await worker.queue(batch, broken);
    const retried = await getQueueResult(batch, createExecutionContext());
    expect(retried.retryMessages).toMatchObject([{ msgId: "r" }]);
    expect(retried.explicitAcks).toEqual([]);

    expect((await deliver(QUEUE, { nonsense: true })).explicitAcks).toEqual(["m0"]);
  });

  it("creates each order once when the same message is handled twice at the same moment", async () => {
    const who = person("imp-twice");
    const before = await orderCount(who);
    const importId = await startImport(who, [GOOD, GOOD, GOOD]);
    await Promise.all([deliver(QUEUE, sent[0]), deliver(QUEUE, sent[0])]);
    expect(await orderCount(who)).toBe(before + 3);
    expect(await statusOf(who, importId)).toMatchObject({ imported: 3, failed: 0 });
  });

  it("leaves a stopped import alone when its dead letter arrives", async () => {
    const who = person("imp-stopped");
    const importId = await startImport(who, [GOOD]);
    await env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = 'imp-stopped'").run();
    await deliver(QUEUE, sent[0]);
    await deliver(DLQ, sent[0]);
    expect(await statusOf(who, importId)).toMatchObject({ state: "stopped", imported: 0, failed: 0 });
  });

  it("stops the import when the file can't be queued, and says to check before resending", async () => {
    const who = person("imp-nosend");
    vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockRejectedValue(new Error("queue unavailable"));
    const result = await callTool(signedInAs(who), "bulk_import_orders", { csv: `${HEADER}\n${GOOD}` });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("before sending the file again");
    const latest = await callTool(signedInAs(who), "get_import_status", {});
    expect(latest.structuredContent).toMatchObject({ state: "stopped", imported: 0 });
  });

  it("reports an import that never finished as incomplete, not as running forever", async () => {
    const who = person("imp-start");
    const importId = await startImport(who, [GOOD]);
    await forTenant(who, (db) =>
      db.query("UPDATE sales.imports SET created_at = now() - interval '3 days' WHERE org_id = $1 AND import_id = $2", [
        who.orgId,
        importId,
      ]),
    );
    expect(await statusOf(who, importId)).toMatchObject({ state: "incomplete", imported: 0 });
  });

  it("marks the rows of a dead-lettered message failed, so the import finishes", async () => {
    const who = person("imp-dlq");
    const importId = await startImport(who, [GOOD, GOOD]);
    const whole = sent[0]!;
    await deliver(QUEUE, { ...whole, rows: whole.rows.slice(0, 1) });
    await deliver(DLQ, whole);

    const status = await statusOf(who, importId);
    expect(status).toMatchObject({ state: "finished", imported: 1, failed: 1 });
    expect(status.failures).toEqual([{ row: 3, reason: GAVE_UP }]);
  });
});
