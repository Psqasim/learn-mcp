// The data matrix (book lesson 19.12): act as one company against every
// table and every tool, and find nothing of another company's.
//
// Runs on the real Neon test database (inventory_test) as the connector role
// stockroom_app, the role the deployed Worker uses. Company B has one supplier,
// product and purchase order company A doesn't: "Zeta Only-B Supplies",
// ZETA-ONLY-B and PO-ZETA-1.
import { describe, expect, it } from "vitest";
import { forTenant, withDb } from "../src/db";
import { callTool, signedInAs, USER_A, USER_B } from "./mcp-client";

const TENANT_TABLES = [
  "inventory.categories",
  "inventory.suppliers",
  "inventory.products",
  "inventory.stock_movements",
  "inventory.purchase_orders",
  "inventory.purchase_order_lines",
  "inventory.company_settings",
  "inventory.audit_log",
];
// Billing tables: company rows under the same policies.
const BILLING = ["inventory.company_plan", "inventory.checkout_sessions", "inventory.stripe_events"];
const ALL_TABLES = [...TENANT_TABLES, ...BILLING];
// What company A's own seed gives it rows in.
const SEEDED = TENANT_TABLES;

async function errorCode(work: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await work();
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe("the policies themselves", () => {
  it("every company table has row-level security enabled AND forced, with one policy that checks reads and writes", async () => {
    const rows = await withDb("shared", async (db) => {
      const result = await db.query<{
        table_name: string;
        enabled: boolean;
        forced: boolean;
        policies: number;
        qual: string | null;
        with_check: string | null;
      }>(
        `SELECT n.nspname || '.' || c.relname AS table_name,
                c.relrowsecurity AS enabled,
                c.relforcerowsecurity AS forced,
                (SELECT count(*)::int FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname) AS policies,
                (SELECT p.qual FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname LIMIT 1) AS qual,
                (SELECT p.with_check FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname LIMIT 1) AS with_check
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname || '.' || c.relname = ANY ($1)`,
        [ALL_TABLES],
      );
      return result.rows;
    });
    expect(rows).toHaveLength(ALL_TABLES.length);
    for (const row of rows) {
      expect(row, row.table_name).toMatchObject({ enabled: true, forced: true, policies: 1 });
      expect(row.qual, row.table_name).toContain("current_setting('app.tenant_id'");
      expect(row.with_check, row.table_name).toContain("current_setting('app.tenant_id'");
    }
  });

  it("every table of the inventory schema is in the list above (a new table can't skip the matrix)", async () => {
    const found = await withDb("shared", async (db) =>
      (await db.query(`SELECT 'inventory.' || tablename AS name FROM pg_tables WHERE schemaname = 'inventory' ORDER BY 1`)).rows.map((r) => r.name),
    );
    expect(found).toEqual([...ALL_TABLES].sort());
  });

  it("the only SECURITY DEFINER functions are the two webhook lookups, and there is no view", async () => {
    const found = await withDb("shared", async (db) => {
      const definers = await db.query(
        `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%' AND p.prosecdef
          ORDER BY 1`,
      );
      const views = await db.query(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname IN ('inventory', 'billing') AND c.relkind IN ('v', 'm')`,
      );
      return { definers: definers.rows, views: views.rows };
    });
    expect(found).toEqual({
      definers: [{ proname: "company_for_session" }, { proname: "company_for_subscription" }],
      views: [],
    });
  });
});

describe("as company A, every table", () => {
  it.each(SEEDED)("%s: sees only A's rows, and some of them", async (table) => {
    const [row] = await forTenant({ orgId: "org-a", tier: "shared" }, async (db) => {
      const result = await db.query(
        `SELECT count(*)::int AS mine, count(*) FILTER (WHERE org_id <> 'org-a')::int AS others FROM ${table}`,
      );
      return result.rows;
    });
    expect(row.others).toBe(0);
    expect(row.mine).toBeGreaterThan(0);
  });

  it.each(ALL_TABLES)("%s: asking for B's rows by name finds none", async (table) => {
    const [row] = await forTenant({ orgId: "org-a", tier: "shared" }, async (db) => {
      const result = await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = 'org-b'`);
      return result.rows;
    });
    expect(row.n).toBe(0);
  });

  it.each(ALL_TABLES)("%s: with no company set, sees nothing at all (fails closed)", async (table) => {
    const [row] = await withDb("shared", async (db) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows);
    expect(row.n).toBe(0);
  });

  // The writes below use REAL ids of company B, so that only the policy can
  // stop them: with fake ids a foreign key would refuse the row anyway and hide
  // a broken policy. Each attempt runs as company A in a transaction that is
  // always rolled back, so even a broken policy would leave B's data alone.
  async function companyBIds() {
    return forTenant({ orgId: "org-b", tier: "shared" }, async (db) => {
      const { rows } = await db.query(
        `SELECT (SELECT supplier_id FROM inventory.suppliers WHERE org_id = $1 AND name = 'Zeta Only-B Supplies') AS supplier_id,
                (SELECT product_id FROM inventory.products WHERE org_id = $1 AND sku = 'ZETA-ONLY-B') AS product_id,
                (SELECT po_id FROM inventory.purchase_orders WHERE org_id = $1 AND po_number = 'PO-ZETA-1') AS po_id,
                (SELECT category_id FROM inventory.categories WHERE org_id = $1 LIMIT 1) AS category_id`,
        ["org-b"],
      );
      return rows[0] as { supplier_id: number; product_id: number; po_id: number; category_id: number };
    });
  }

  async function writeAsCompanyA(sql: string, params: unknown[]): Promise<string> {
    return withDb("shared", async (db) => {
      await db.query("BEGIN");
      try {
        await db.query("SELECT set_config('app.tenant_id', 'org-a', true)");
        await db.query(sql, params);
        return "written"; // the policy let it through
      } catch (error) {
        return (error as { code?: string }).code ?? "unknown error";
      } finally {
        await db.query("ROLLBACK").catch(() => {});
      }
    });
  }

  it("can't write a stock movement for company B's real product (WITH CHECK)", async () => {
    const b = await companyBIds();
    const result = await writeAsCompanyA(
      `INSERT INTO inventory.stock_movements (org_id, product_id, quantity, kind, created_by) VALUES ('org-b', $1, 5, 'receipt', 'sneaky')`,
      [b.product_id],
    );
    expect(result).toBe("42501"); // new row violates row-level security policy
  });

  it("can't add a line to company B's real purchase order (WITH CHECK)", async () => {
    const b = await companyBIds();
    const result = await writeAsCompanyA(
      `INSERT INTO inventory.purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost) VALUES ('org-b', $1, 9, $2, 1, 1.00)`,
      [b.po_id, b.product_id],
    );
    expect(result).toBe("42501");
  });

  it("can't create a purchase order for company B's real supplier (WITH CHECK)", async () => {
    const b = await companyBIds();
    const result = await writeAsCompanyA(
      `INSERT INTO inventory.purchase_orders (org_id, po_number, supplier_id, created_by) VALUES ('org-b', 'PO-SNEAKY', $1, 'sneaky')`,
      [b.supplier_id],
    );
    expect(result).toBe("42501");
  });

  it("an UPDATE aimed at B's rows changes nothing (the policy hides them)", async () => {
    const changed = await withDb("shared", async (db) => {
      await db.query("BEGIN");
      try {
        await db.query("SELECT set_config('app.tenant_id', 'org-a', true)");
        return (await db.query(`UPDATE inventory.products SET reorder_point = 9999 WHERE org_id = 'org-b'`)).rowCount;
      } finally {
        await db.query("ROLLBACK").catch(() => {});
      }
    });
    expect(changed).toBe(0);
  });

  it("can't delete or truncate anything", async () => {
    for (const sql of [
      "DELETE FROM inventory.suppliers WHERE org_id = 'org-b'",
      "TRUNCATE inventory.stock_movements",
    ]) {
      expect(await errorCode(() => forTenant({ orgId: "org-a", tier: "shared" }, (db) => db.query(sql))), sql).toBe("42501");
    }
  });

  it("the company setting ends with the transaction, so the next use of the connection has none", async () => {
    const [row] = await withDb("shared", async (db) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', 'org-a', true)");
      await db.query("COMMIT");
      return (await db.query("SELECT current_setting('app.tenant_id', true) AS tenant")).rows;
    });
    expect(row.tenant ?? "").toBe("");
  });
});

describe("as company A, every tool", () => {
  const asA = signedInAs(USER_A);
  const asB = signedInAs(USER_B);

  // What company A may call, with arguments that return as much as possible.
  const calls: [string, Record<string, unknown>][] = [
    ["get_stock_levels", { limit: 50 }],
    ["get_stock_levels", { lowOnly: true, limit: 50 }],
    ["get_stock_levels", { search: "Zeta" }],
    ["get_stock_levels", { supplier: "Zeta Only-B Supplies" }],
    ["get_product", { sku: "GR-001" }],
    ["list_suppliers", {}],
    ["list_purchase_orders", { limit: 50 }],
    ["suggest_reorders", {}],
    ["show_inventory_dashboard", {}],
    ["list_company_members", {}],
    ["list_audit_log", { limit: 50 }],
    ["get_company_settings", {}],
    ["get_my_plan", {}],
  ];

  it.each(calls)("%s %j: answers, and never shows company B's supplier, product or order", async (tool, args) => {
    const result = await callTool(asA, tool, args);
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    const everything = JSON.stringify(result);
    expect(everything).not.toContain("Zeta");
    expect(everything).not.toContain("ZETA-ONLY-B");
    expect(everything).not.toContain("PO-ZETA-1");
  });

  it("A can't read B's product or purchase order by name", async () => {
    expect((await callTool(asA, "get_product", { sku: "ZETA-ONLY-B" })).isError).toBe(true);
    expect((await callTool(asA, "get_purchase_order", { poNumber: "PO-ZETA-1" })).isError).toBe(true);
  });

  it("the matrix can see a leak: company B's own answers do contain Zeta", async () => {
    const result = await callTool(asB, "get_stock_levels", { search: "Zeta" });
    expect(JSON.stringify(result)).toContain("ZETA-ONLY-B");
  });

  it("company A's tools still see A's own data (a query outside forTenant would see nothing)", async () => {
    const levels = await callTool(asA, "get_stock_levels", { limit: 50 });
    expect(levels.structuredContent.levels).toHaveLength(12);
    const dashboard = await callTool(asA, "show_inventory_dashboard", {});
    expect(dashboard.structuredContent.products).toBe(12);
  });
});
