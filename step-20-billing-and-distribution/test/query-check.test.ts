// The query check: the one bug the data matrix can't see.
//
// If a tool's query forgets its own `org_id = $1` filter, row-level security
// still hides the other companies' rows, so every answer looks right and the
// data matrix passes. The code is still wrong: the day a role without the
// policies runs it (a script as the owner, a later refactor), it leaks.
//
// So run every tool query twice with company A:
//   1. as the connector, inside forTenant('org-a')  -> what the tool returns;
//   2. as the owner, which has BYPASSRLS             -> only the query's own
//                                                      filter limits it.
// With a correct filter both give the same rows. Without one, the owner's run
// also counts companies B and writer, and the two differ.
//
// TEST ONLY: the owner's connection string reaches this test as a binding
// from vitest.config.ts, for the test databases alone.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { CREATE_ORDER_SQL, ORDER_SQL, SUMMARY_SQL } from "../src/orders";
import { DASHBOARD_SQL } from "../src/dashboard";
import { OPTIONS_SQL } from "../src/order-form";
import { PLAYBOOK_SQL } from "../src/playbook";
import { EVENT_SQL } from "../src/events";
import { AUDIT_SQL } from "../src/guard";
import { BILLING_SQL } from "../src/billing";
import { IMPORT_SQL } from "../src/imports";
import { REPORT_SQL } from "../src/reports";
import { COMPARISONS, MULTI_PRODUCT_ROWS_SQL, QUESTIONS, SCHEMA_SQL } from "../src/sales";
import { testEmbed, toVectorLiteral } from "../lib/embedding.mjs";
import { POLICY_SEARCH_SQL, PRODUCT_SEARCH_SQL } from "../src/search";

const ORG = "org-a";

// A question vector for the two search queries (from the offline test
// embedder: this check is about the SQL's own org_id filter, not about ranking).
const questionVector = (text: string) => toVectorLiteral(testEmbed([text])[0]!);
// Company A is on the shared tier, so forTenant routes it to the shared
// database, the one TEST_OWNER_DATABASE_URL points at.
const SHARED_A = { orgId: ORG, tier: "shared" } as const;

// Every read query a tool runs, with parameters for company A that return
// as many rows as possible.
const QUERIES: [string, string, unknown[]][] = [
  ...Object.entries(QUESTIONS).map(([name, q]): [string, string, unknown[]] => [
    `question ${name}`,
    q.sql,
    q.ranked ? [ORG, 500] : [ORG],
  ]),
  ...Object.entries(COMPARISONS).flatMap(([name, c]): [string, string, unknown[]][] => [
    [`comparison ${name} (sheet)`, c.flatSql, [ORG]],
    [`comparison ${name} (tables)`, c.normalizedSql, [ORG]],
  ]),
  ["multi-product rows", MULTI_PRODUCT_ROWS_SQL, [ORG]],
  ["company playbook", PLAYBOOK_SQL.read, [ORG]],
  ["company plan", BILLING_SQL.plan, [ORG]],
  ["import lookup", IMPORT_SQL.find, [ORG, "00000000-0000-4000-8000-00000000000a", "test-seed"]],
  ["import customer lookup", IMPORT_SQL.customers, [ORG, ["bilal traders"]]],
  ["import status", IMPORT_SQL.status, [ORG, "test-seed", null]],
  ["import failures", IMPORT_SQL.failures, [ORG, "00000000-0000-4000-8000-00000000000a", 20]],
  ["audit log", AUDIT_SQL.recent, [ORG, 1000]],
  ["events waiting", EVENT_SQL.pending, [ORG]],
  ["recent events", EVENT_SQL.recent, [ORG, null, 500]],
  ["newest event", EVENT_SQL.latest, [ORG, "order.created"]],
  ["events after a cursor", EVENT_SQL.after, [ORG, "order.created", "1970-01-01 00:00:00+00", "00000000-0000-0000-0000-000000000000", 500]],
  ["month total", EVENT_SQL.month, [ORG, "2026-11-01", "1"]],
  ["report lookup", REPORT_SQL.find, [ORG, "00000000-0000-4000-8000-0000000000aa"]],
  ["report newest order", REPORT_SQL.newest, [ORG]],
  ["report page", REPORT_SQL.page, [ORG, "2030-01-01", 2147483647, "2000-01-01", 0, 500]],
  ["report period size", REPORT_SQL.count, [ORG, "2000-01-01", "2030-01-01"]],
  ["report status", REPORT_SQL.status, [ORG, "test-seed", null, true]],
  ["schema row counts", SCHEMA_SQL.rowCounts, [ORG]],
  ["list_orders page", ORDER_SQL.page, [ORG, null, null, null, null, null, null, 500]],
  ["list_orders totals", ORDER_SQL.totals, [ORG, null, null, null, null]],
  ...Object.entries(SUMMARY_SQL).map(([name, sql]): [string, string, unknown[]] => [
    `summary by ${name}`,
    sql,
    [ORG, null, null, 500],
  ]),
  ["dashboard totals", DASHBOARD_SQL.totals, [ORG, null, null]],
  ["dashboard first order", DASHBOARD_SQL.firstOrder, [ORG]],
  // The order form's two drop-downs (step 9), with a limit above company A's counts.
  ["order form customers", OPTIONS_SQL.customers, [ORG, 500]],
  ["order form products", OPTIONS_SQL.products, [ORG, 500]],
  ["create_order customer lookup", CREATE_ORDER_SQL.customer, [ORG, "Bilal Traders"]],
  ["create_order product lookup", CREATE_ORDER_SQL.products, [ORG, ["sugar 1kg", "basmati rice 5kg"]]],
  // Search by meaning (step 8): the two vector queries, with a limit large
  // enough to return every passage and product of company A.
  ["search_sales_policy passages", POLICY_SEARCH_SQL, [ORG, questionVector("discount on a first order"), 500]],
  ["find_products", PRODUCT_SEARCH_SQL, [ORG, questionVector("washing powder for cleaning clothes"), 500]],
];

async function asOwner(sql: string, params: unknown[]) {
  const url = (env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL;
  const client = new Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  try {
    return (await client.query(sql, params)).rows;
  } finally {
    await client.end().catch(() => {});
  }
}

const sorted = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();

describe("every tool query filters on its own, without row-level security's help", () => {
  it("the owner role really does bypass row-level security (otherwise this check proves nothing)", async () => {
    const rows = await asOwner("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user", []);
    expect(rows[0].rolbypassrls).toBe(true);
  });

  it("the check catches a query with no org_id filter", async () => {
    const unscoped = "SELECT count(*)::int AS orders FROM sales.orders";
    const tool = await forTenant(SHARED_A, async (db) => (await db.query(unscoped)).rows);
    const owner = await asOwner(unscoped, []);
    expect(owner).not.toEqual(tool); // the owner counts every company's orders
  });

  // create_order's read-back takes an order id. Ids are unique across all
  // companies, so the usual check (same rows both ways for A's own order)
  // couldn't see a missing org_id filter. Asking for company B's order id
  // with company A's $1 can: with the filter, even the owner gets nothing.
  it("create_order read-back: A's own order matches both ways, and B's order id gives nothing even to the owner", async () => {
    const [own] = await asOwner("SELECT order_id FROM sales.orders WHERE org_id = $1 LIMIT 1", [ORG]);
    const [other] = await asOwner("SELECT order_id FROM sales.orders WHERE org_id = 'org-b' LIMIT 1", []);

    const tool = await forTenant(SHARED_A, async (db) => (await db.query(CREATE_ORDER_SQL.saved, [ORG, own.order_id])).rows);
    expect(tool.length).toBeGreaterThan(0);
    expect(sorted(await asOwner(CREATE_ORDER_SQL.saved, [ORG, own.order_id]))).toEqual(sorted(tool));

    expect(await asOwner(CREATE_ORDER_SQL.saved, [ORG, other.order_id])).toEqual([]);
  });

  it.each(QUERIES)("%s", async (_name, sql, params) => {
    const tool = await forTenant(SHARED_A, async (db) => (await db.query(sql, params)).rows);
    const owner = await asOwner(sql, params);
    expect(tool.length).toBeGreaterThan(0);
    expect(sorted(owner)).toEqual(sorted(tool));
  });
});
