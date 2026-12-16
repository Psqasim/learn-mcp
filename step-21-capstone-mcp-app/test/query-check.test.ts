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
// from vitest.config.ts, for the test database alone.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { AUDIT_SQL } from "../src/guard";
import { BILLING_SQL } from "../src/billing";
import { INVENTORY_SQL } from "../src/inventory";
import { SETTINGS_SQL } from "../src/settings";

const ORG = "org-a";
const SHARED_A = { orgId: ORG, tier: "shared" } as const;

// Every read query a tool runs, with parameters for company A that return
// as many rows as possible.
const QUERIES: [string, string, unknown[]][] = [
  ["stock levels", INVENTORY_SQL.levels, [ORG, null, null, null, false, 100, 500, 0]],
  ["stock levels, low only", INVENTORY_SQL.levels, [ORG, null, null, null, true, 100, 500, 0]],
  ["product", INVENTORY_SQL.product, [ORG, "GR-001"]],
  ["recent movements", INVENTORY_SQL.recentMovements, [ORG, "GR-001", 50]],
  ["suppliers", INVENTORY_SQL.suppliers, [ORG]],
  ["supplier by name", INVENTORY_SQL.supplierByName, [ORG, "Al-Noor Traders"]],
  ["products by sku", INVENTORY_SQL.productsBySkus, [ORG, ["gr-001", "gr-002", "hh-001"]]],
  ["purchase order", INVENTORY_SQL.po, [ORG, "PO-DEMO-1"]],
  ["purchase order, locked", INVENTORY_SQL.poLock, [ORG, "PO-DEMO-1"]],
  ["purchase order list", INVENTORY_SQL.poList, [ORG, null, 500]],
  ["dashboard numbers", INVENTORY_SQL.kpis, [ORG, 100]],
  ["dashboard open orders", INVENTORY_SQL.poSummary, [ORG]],
  ["dashboard best sellers", INVENTORY_SQL.topMovers, [ORG, 3650]],
  ["company settings", SETTINGS_SQL.read, [ORG]],
  ["audit log", AUDIT_SQL.recent, [ORG, 1000]],
  ["company plan", BILLING_SQL.plan, [ORG]],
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
    const unscoped = "SELECT count(*)::int AS products FROM inventory.products";
    const tool = await forTenant(SHARED_A, async (db) => (await db.query(unscoped)).rows);
    const owner = await asOwner(unscoped, []);
    expect(owner).not.toEqual(tool); // the owner counts every company's products
  });

  // The two queries that take an internal id. Ids can repeat across companies,
  // so the usual check couldn't see a missing org_id filter. Asking for company
  // B's id with company A's $1 can: with the filter, even the owner gets nothing.
  it("stock on hand and order lines: A's own id matches both ways, and B's id gives nothing even to the owner", async () => {
    const [ownProduct] = await asOwner("SELECT product_id FROM inventory.products WHERE org_id = $1 AND sku = 'GR-001'", [ORG]);
    const [otherProduct] = await asOwner("SELECT product_id FROM inventory.products WHERE org_id = 'org-b' AND sku = 'ZETA-ONLY-B'", []);
    const [ownPo] = await asOwner("SELECT po_id FROM inventory.purchase_orders WHERE org_id = $1 AND po_number = 'PO-DEMO-1'", [ORG]);
    const [otherPo] = await asOwner("SELECT po_id FROM inventory.purchase_orders WHERE org_id = 'org-b' AND po_number = 'PO-ZETA-1'", []);

    for (const [sql, own, other] of [
      [INVENTORY_SQL.onHand, ownProduct.product_id, otherProduct.product_id],
      [INVENTORY_SQL.poLines, ownPo.po_id, otherPo.po_id],
    ] as const) {
      const tool = await forTenant(SHARED_A, async (db) => (await db.query(sql, [ORG, own])).rows);
      expect(tool.length).toBeGreaterThan(0);
      expect(sorted(await asOwner(sql, [ORG, own]))).toEqual(sorted(tool));
      const foreign = await asOwner(sql, [ORG, other]);
      // onHand is an aggregate: it answers 0, never B's 1000.
      expect(JSON.stringify(foreign)).not.toContain("1000");
      expect(foreign.every((r) => !("sku" in r) || r.sku !== "ZETA-ONLY-B")).toBe(true);
    }
  });

  it.each(QUERIES)("%s", async (_name, sql, params) => {
    const tool = await forTenant(SHARED_A, async (db) => (await db.query(sql, params)).rows);
    const owner = await asOwner(sql, params);
    expect(tool.length).toBeGreaterThan(0);
    expect(sorted(owner)).toEqual(sorted(tool));
  });
});
