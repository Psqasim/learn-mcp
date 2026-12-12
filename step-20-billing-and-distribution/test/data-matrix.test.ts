// The data matrix (book lesson 19.12): act as one company against every
// table and every tool, and find nothing of another company's.
//
// Runs on the real Neon test database (stockroom_test) as the connector role
// stockroom_app, the role the deployed Worker uses. Company B has one
// customer company A doesn't: "Zeta Only-B Store", with order SO-ZETA-1.
import { describe, expect, it } from "vitest";
import { forTenant, withDb } from "../src/db";
import { COMPARISON_NAMES, QUESTION_NAMES } from "../src/sales";
import { callTool, signedInAs, USER_A, USER_B } from "./mcp-client";

// Every table that holds company rows (all of them have org_id).
const READABLE = [
  "sales.categories",
  "sales.products",
  "sales.customers",
  "sales.orders",
  "sales.order_items",
  "staging.flat_sales",
];
// The connector has no grant on these at all: they are the owner's history.
const NOT_GRANTED = ["staging.order_lines_1nf", "staging.orders_2nf", "staging.products_2nf", "staging.order_lines_2nf"];
// Step 20's billing tables: company rows under the same policies.
const BILLING = ["sales.company_plan", "sales.checkout_sessions", "sales.stripe_events"];
const ALL_TABLES = [...READABLE, ...NOT_GRANTED, ...BILLING];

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

  it.each(["shared", "enterprise"] as const)("%s database: the only SECURITY DEFINER functions are the two webhook lookups, and there is no view", async (tier) => {
    const found = await withDb(tier, async (db) => {
      const definers = await db.query(
        `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%' AND p.prosecdef
          ORDER BY 1`,
      );
      const views = await db.query(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname IN ('sales', 'staging') AND c.relkind IN ('v', 'm')`,
      );
      return { definers: definers.rows, views: views.rows };
    });
    // Each takes one Stripe id and returns one company id (migration 0019), in
    // every schema of the database except the system ones.
    expect(found).toEqual({
      definers: [{ proname: "company_for_session" }, { proname: "company_for_subscription" }],
      views: [],
    });
  });
});

describe("as company A, every table", () => {
  it.each(READABLE)("%s: sees only A's rows, and some of them", async (table) => {
    const [row] = await forTenant({ orgId: "org-a", tier: "shared" }, async (db) => {
      const result = await db.query(
        `SELECT count(*)::int AS mine, count(*) FILTER (WHERE org_id <> 'org-a')::int AS others FROM ${table}`,
      );
      return result.rows;
    });
    expect(row.others).toBe(0);
    expect(row.mine).toBeGreaterThan(0);
  });

  it.each(READABLE)("%s: asking for B's rows by name finds none", async (table) => {
    const [row] = await forTenant({ orgId: "org-a", tier: "shared" }, async (db) => {
      const result = await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = 'org-b'`);
      return result.rows;
    });
    expect(row.n).toBe(0);
  });

  it.each(READABLE)("%s: with no company set, sees nothing at all (fails closed)", async (table) => {
    const [row] = await withDb("shared", async (db) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows);
    expect(row.n).toBe(0);
  });

  it.each(NOT_GRANTED)("%s: can't be read by the connector at all", async (table) => {
    expect(await errorCode(() => forTenant({ orgId: "org-a", tier: "shared" }, (db) => db.query(`SELECT 1 FROM ${table} LIMIT 1`)))).toBe("42501");
  });

  // The writes below use REAL ids of company B (its Zeta customer and order,
  // and its Sugar product), so that only the policy can stop them: with fake
  // ids a foreign key would refuse the row anyway and hide a broken policy.
  // Each attempt runs as company A in a transaction that is always rolled
  // back, so even if the policy were broken nothing would stay in B's data.
  async function companyBIds() {
    return forTenant({ orgId: "org-b", tier: "shared" }, async (db) => {
      const { rows } = await db.query(
        `SELECT (SELECT customer_id FROM sales.customers WHERE org_id = $1 AND name = 'Zeta Only-B Store') AS customer_id,
                (SELECT order_id FROM sales.orders WHERE org_id = $1 AND order_number = 'SO-ZETA-1') AS order_id,
                (SELECT product_id FROM sales.products WHERE org_id = $1 AND name = 'Sugar 1kg') AS product_id`,
        ["org-b"],
      );
      return rows[0] as { customer_id: number; order_id: number; product_id: number };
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

  it("can't write an order for company B, even with B's real customer (WITH CHECK)", async () => {
    const b = await companyBIds();
    const result = await writeAsCompanyA(
      `INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
       VALUES ('org-b', 'SO-SNEAKY-1', $1, current_date)`,
      [b.customer_id],
    );
    expect(result).toBe("42501"); // new row violates row-level security policy
  });

  it("can't add a line to company B's real order (WITH CHECK)", async () => {
    const b = await companyBIds();
    const result = await writeAsCompanyA(
      `INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
       VALUES ('org-b', $1, $2, 1, 1.00)`,
      [b.order_id, b.product_id],
    );
    expect(result).toBe("42501");
  });

  it("can't change or remove anything: no UPDATE, DELETE or TRUNCATE right", async () => {
    for (const sql of [
      "UPDATE sales.orders SET order_date = order_date WHERE org_id = 'org-b'",
      "DELETE FROM sales.customers WHERE org_id = 'org-b'",
      "TRUNCATE sales.order_items",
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
    ["describe_schema", {}],
    ...QUESTION_NAMES.map((question): [string, Record<string, unknown>] => [
      "answer_business_question",
      { question, limit: 20 },
    ]),
    ...COMPARISON_NAMES.map((comparison): [string, Record<string, unknown>] => ["compare_designs", { comparison }]),
    ["list_orders", { limit: 50 }],
    ["list_orders", { customer: "Zeta Only-B Store" }],
    ["list_orders", { product: "Basmati Rice 5kg", limit: 50 }],
    ["get_sales_summary", { groupBy: "customer", limit: 50 }],
    ["get_sales_summary", { groupBy: "product", limit: 50 }],
    ["get_sales_summary", { groupBy: "month", limit: 50 }],
  ];

  it.each(calls)("%s %j: answers, and never shows company B's customer or order", async (tool, args) => {
    const result = await callTool(asA, tool, args);
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    const everything = JSON.stringify(result);
    expect(everything).not.toContain("Zeta");
    expect(everything).not.toContain("SO-ZETA-1");
    expect(everything).not.toContain("1550000.00");
  });

  it("the matrix can see a leak: company B's own answers do contain Zeta", async () => {
    const result = await callTool(asB, "get_sales_summary", { groupBy: "customer", limit: 50 });
    expect(JSON.stringify(result)).toContain("Zeta Only-B Store");
  });

  it("company A's tools still see A's own data (a query outside forTenant would see nothing)", async () => {
    const orders = await callTool(asA, "list_orders", {});
    expect(orders.structuredContent.totals.orders).toBe(148);
    const summary = await callTool(asA, "answer_business_question", { question: "sales_summary" });
    expect(summary.structuredContent.rows[0].orders).toBe(148);
  });
});
