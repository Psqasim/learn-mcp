// The order draft and the write-rate limit: real Durable Objects in the
// Workers runtime, and the real Neon test database for submit_draft. Orders go
// to org-writer only (see global-setup.ts). Each test signs in as its own
// user, so one test's draft and counter never touch another's.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { userState } from "../src/draft-tools";
import { createOrder } from "../src/orders";
import { tenantObjectName, type TenantContext } from "../src/tenant";
import { DRAFT_TTL_MS, WRITES_PER_MINUTE } from "../src/user-state";
import { call, callTool, signedInAs } from "./mcp-client";

function person(userId: string, orgId = "org-writer", role: TenantContext["role"] = "member"): TenantContext {
  return { orgId, userId, role, tier: "shared", requestId: `test-${userId}` };
}

const today = () => new Date().toISOString().slice(0, 10);

async function orderCount(who: TenantContext): Promise<number> {
  const result = await callTool(signedInAs(who), "list_orders", { limit: 1 });
  return result.structuredContent.totals.orders;
}

const RICE = { product: "Basmati Rice 5kg", quantity: 2 };
const SUGAR = { product: "Sugar 1kg", quantity: 3 };

describe("the order draft", () => {
  it("is built over several calls, kept between requests and recorded by submit_draft", async () => {
    const who = person("draft-build");
    const as = signedInAs(who);
    await callTool(as, "add_to_draft", { customer: "Bilal Traders" });
    await callTool(as, "add_to_draft", { items: [RICE] });
    await callTool(as, "add_to_draft", { items: [SUGAR, { product: "basmati rice 5KG", quantity: 1 }] });

    const viewed = await callTool(as, "view_draft", {});
    expect(viewed.structuredContent.draft.customer).toBe("Bilal Traders");
    // The same product in any letter case is one line.
    expect(viewed.structuredContent.draft.items).toEqual([{ product: "Basmati Rice 5kg", quantity: 3 }, SUGAR]);

    const before = await orderCount(who);
    const submitted = await callTool(as, "submit_draft", {});
    expect(submitted.isError).toBeFalsy();
    expect(submitted.structuredContent).toMatchObject({ customer: "Bilal Traders", orderDate: today() });
    expect(submitted.structuredContent.lines).toHaveLength(2);
    expect(await orderCount(who)).toBe(before + 1);
    expect((await callTool(as, "view_draft", {})).structuredContent.draft.updatedAt).toBeNull();
  });

  it("is kept when the order can't be saved", async () => {
    const who = person("draft-bad-name");
    const as = signedInAs(who);
    await callTool(as, "add_to_draft", { customer: "Bilal Traders", items: [{ product: "Golden Apples", quantity: 1 }] });
    const before = await orderCount(who);

    const result = await callTool(as, "submit_draft", {});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('No product named "Golden Apples"');
    expect(result.content[0].text).toContain("Your draft is kept");
    expect(await orderCount(who)).toBe(before);
    expect((await callTool(as, "view_draft", {})).structuredContent.draft.items).toHaveLength(1);

    // And it is not left locked.
    expect((await callTool(as, "clear_draft", {})).isError).toBeFalsy();
  });

  it("says what is missing instead of submitting", async () => {
    const as = signedInAs(person("draft-empty"));
    expect((await callTool(as, "submit_draft", {})).content[0].text).toContain("There is no draft");
    await callTool(as, "add_to_draft", { items: [SUGAR] });
    expect((await callTool(as, "submit_draft", {})).content[0].text).toContain("still needs a customer");
  });

  it("is recorded once when submit_draft is called twice at the same moment", async () => {
    const who = person("draft-twice");
    const as = signedInAs(who);
    await callTool(as, "add_to_draft", { customer: "Bilal Traders", items: [SUGAR] });
    const before = await orderCount(who);

    const results = await Promise.all([callTool(as, "submit_draft", {}), callTool(as, "submit_draft", {})]);
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(await orderCount(who)).toBe(before + 1);
  });

  it("is not recorded again when an earlier submit saved but never answered", async () => {
    const who = person("draft-lost-answer");
    const as = signedInAs(who);
    await callTool(as, "add_to_draft", { customer: "Bilal Traders", items: [SUGAR] });

    // The earlier submit: the order is saved, then the answer is lost.
    const state = userState(who);
    const start = await state.startSubmit(today());
    if (!start.ok) throw new Error(start.reason);
    await forTenant(who, (db) =>
      createOrder(db, who.orgId, {
        customer: "Bilal Traders",
        items: [SUGAR],
        orderDate: start.orderDate,
        orderNumber: start.orderNumber,
      }),
    );
    await state.releaseSubmit(start.orderNumber);

    const before = await orderCount(who);
    const retry = await callTool(as, "submit_draft", {});
    expect(retry.isError).toBe(true);
    expect(retry.content[0].text).toContain(`already recorded as order ${start.orderNumber}`);
    expect(await orderCount(who)).toBe(before);
  });

  it("refuses more than the draft can hold, and changes nothing", async () => {
    const as = signedInAs(person("draft-limits"));
    await callTool(as, "add_to_draft", { items: [{ product: "Sugar 1kg", quantity: 10_000 }] });
    const over = await callTool(as, "add_to_draft", { items: [{ product: "Sugar 1kg", quantity: 1 }] });
    expect(over.isError).toBe(true);
    expect((await callTool(as, "view_draft", {})).structuredContent.draft.items[0].quantity).toBe(10_000);

    for (const args of [{}, { items: [] }, { customer: "x", orgId: "org-a" }]) {
      const refused = await callTool(as, "add_to_draft", args);
      expect(refused.isError ?? Boolean(refused.error), JSON.stringify(args)).toBe(true);
    }
  });
});

describe("an unfinished submit", () => {
  // As if the save took longer than the lock, or the Worker died.
  async function expireLock(who: TenantContext, updatedAt?: number) {
    await runInDurableObject(userState(who), (_object, ctx) => {
      const row = ctx.storage.sql.exec<{ body: string }>("SELECT body FROM draft").one();
      const body = JSON.parse(row.body);
      ctx.storage.sql.exec(
        "UPDATE draft SET body = ?",
        JSON.stringify({ ...body, submittingUntil: Date.now() - 1, updatedAt: updatedAt ?? body.updatedAt }),
      );
    });
  }

  it("takes no additions even after the lock has run out, but can be submitted again", async () => {
    const who = person("draft-slow");
    const as = signedInAs(who);
    await callTool(as, "add_to_draft", { customer: "Bilal Traders", items: [SUGAR] });
    await userState(who).startSubmit(today());
    await expireLock(who);

    const added = await callTool(as, "add_to_draft", { items: [RICE] });
    expect(added.isError).toBe(true);
    expect(added.content[0].text).toContain("never finished");
    expect((await callTool(as, "submit_draft", {})).isError).toBeFalsy();
  });

  it("is not removed by the alarm while it is running", async () => {
    const who = person("draft-alarm-submit");
    await callTool(signedInAs(who), "add_to_draft", { customer: "Bilal Traders", items: [SUGAR] });
    const state = userState(who);
    await state.startSubmit(today());
    // A day-old draft whose submit is still running.
    await runInDurableObject(state, (_object, ctx) => {
      const row = ctx.storage.sql.exec<{ body: string }>("SELECT body FROM draft").one();
      const body = { ...JSON.parse(row.body), updatedAt: Date.now() - DRAFT_TTL_MS - 1 };
      ctx.storage.sql.exec("UPDATE draft SET body = ?", JSON.stringify(body));
    });
    await runDurableObjectAlarm(state);
    expect((await state.viewDraft()).items).toHaveLength(1);

    // Once the lock has run out, the old draft goes.
    await expireLock(who);
    await runDurableObjectAlarm(state);
    expect((await state.viewDraft()).updatedAt).toBeNull();
  });
});

describe("tenant isolation of drafts", () => {
  it("names each object from the company and the user", () => {
    expect(tenantObjectName(person("u1", "org-a"))).toBe("org:org-a:user:u1");
  });

  it("never shares a draft between two companies, even for the same user id", async () => {
    const inA = signedInAs(person("same-user", "org-a"));
    const inB = signedInAs(person("same-user", "org-b"));
    await callTool(inA, "add_to_draft", { customer: "Only in A", items: [SUGAR] });

    expect((await callTool(inB, "view_draft", {})).structuredContent.draft).toEqual({
      customer: null,
      items: [],
      updatedAt: null,
    });
    await callTool(inB, "clear_draft", {});
    expect((await callTool(inA, "view_draft", {})).structuredContent.draft.customer).toBe("Only in A");
  });

  it("never shares a draft between two users of one company", async () => {
    await callTool(signedInAs(person("colleague-1")), "add_to_draft", { customer: "Mine" });
    const other = await callTool(signedInAs(person("colleague-2")), "view_draft", {});
    expect(other.structuredContent.draft.customer).toBeNull();
  });
});

describe("the write-rate limit", () => {
  it(`allows exactly ${WRITES_PER_MINUTE} of many simultaneous calls`, async () => {
    const state = userState(person("rate-object"));
    const results = await Promise.all(Array.from({ length: 50 }, () => state.takeWrite()));
    expect(results.filter((r) => r.allowed)).toHaveLength(WRITES_PER_MINUTE);
  });

  it("opens again after a minute", async () => {
    const state = userState(person("rate-window"));
    const start = 1_000_000;
    for (let i = 0; i < WRITES_PER_MINUTE; i++) await state.takeWrite(start);
    expect(await state.takeWrite(start + 30_000)).toEqual({ allowed: false, retryAfterSeconds: 30 });
    expect(await state.takeWrite(start + 60_000)).toEqual({ allowed: true });
  });

  it("holds across simultaneous tool calls, says when to retry, and leaves reading alone", async () => {
    const as = signedInAs(person("rate-tools"));
    const results = await Promise.all(
      Array.from({ length: 30 }, () => callTool(as, "add_to_draft", { items: [{ product: "Sugar 1kg", quantity: 1 }] })),
    );
    const refused = results.filter((r) => r.isError);
    expect(refused).toHaveLength(30 - WRITES_PER_MINUTE);
    expect(refused[0].content[0].text).toMatch(/Rate limit.*Try again in \d+ seconds\. Nothing was changed\./);

    const viewed = await callTool(as, "view_draft", {});
    expect(viewed.structuredContent.draft.items[0].quantity).toBe(WRITES_PER_MINUTE);
    // Another user in the same company is not held back.
    expect((await callTool(signedInAs(person("rate-neighbour")), "clear_draft", {})).isError).toBeFalsy();
  });

  it("is checked by every tool that changes something", async () => {
    const who = person("rate-all", "org-writer", "admin");
    const as = signedInAs(who);
    // Valid arguments for each write tool. A new write tool must be added here.
    const samples: Record<string, Record<string, unknown>> = {
      add_to_draft: { customer: "Bilal Traders" },
      clear_draft: {},
      submit_draft: {},
      bulk_import_orders: { csv: "order_date,customer,product,quantity" },
      start_sales_report: {},
      generate_sales_report: {},
      approve_report: { reportId: "00000000-0000-4000-8000-0000000000aa" },
      create_order: { customer: "Bilal Traders", items: [SUGAR] },
      invite_member: { email: "someone@example.com" },
      remove_member: { userRef: "abcdefgh" },
      update_company_settings: { currency: "USD" },
      update_company_playbook: { salesTargets: "x" },
      add_policy_document: { documentId: "limit-test", text: "1. A rule." },
      upgrade_plan: { plan: "pro" },
    };
    const tools = (await call(as, "tools/list", {})).result.tools;
    const writes = tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => t.name);
    expect(writes.sort()).toEqual(Object.keys(samples).sort());

    const state = userState(who);
    for (let i = 0; i < WRITES_PER_MINUTE; i++) await state.takeWrite();
    const before = await orderCount(who);
    for (const name of writes) {
      const result = await callTool(as, name, samples[name]!);
      expect(result.content[0].text, name).toContain("Rate limit");
    }
    expect(await orderCount(who)).toBe(before);
  });
});

describe("the 24-hour alarm", () => {
  it("keeps a draft changed recently and removes one left alone", async () => {
    const who = person("draft-alarm");
    const as = signedInAs(who);
    await callTool(as, "add_to_draft", { items: [SUGAR] });
    const state = userState(who);
    const alarmAt = await runInDurableObject(state, (_object, ctx) => ctx.storage.getAlarm());
    expect(alarmAt! - Date.now()).toBeGreaterThan(DRAFT_TTL_MS - 60_000);

    // Fired early: the draft stays and the alarm is set again.
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect((await state.viewDraft()).items).toHaveLength(1);

    // As if nobody had touched it for a day.
    await runInDurableObject(state, (_object, ctx) => {
      const row = ctx.storage.sql.exec<{ body: string }>("SELECT body FROM draft").one();
      const body = { ...JSON.parse(row.body), updatedAt: Date.now() - DRAFT_TTL_MS - 1 };
      ctx.storage.sql.exec("UPDATE draft SET body = ?", JSON.stringify(body));
    });
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect((await state.viewDraft()).updatedAt).toBeNull();
  });
});
