// The cross-tenant suite: act as one company and try every way we know to
// reach another company's data, across both tenant databases. Every attempt
// must fail. Runs against the real Neon test databases:
//   stockroom_test (shared)     org-a, org-b, org-writer
//   stockroom_enterprise_test   org-ent, plus org-decoy (planted, see
//                               test/global-setup.ts)
// Company-only markers: "Zeta Only-B Store" / SO-ZETA-1 (org-b, shared) and
// "Enterprise Only Retail" / SO-ENT-1 (org-ent, dedicated).
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import type { TenantContext } from "../../src/tenant";
import { callTool, signedInAs, USER_A, USER_B } from "../mcp-client";

const ENT: TenantContext = { orgId: "org-ent", userId: "user-ent", role: "admin", tier: "enterprise", requestId: "test-ent" };
const asA = signedInAs(USER_A);
const asB = signedInAs(USER_B);
const asEnt = signedInAs(ENT);

const ENT_ONLY = "Enterprise Only Retail";
const B_ONLY = "Zeta Only-B Store";
const BUSINESS_TABLES = ["sales.categories", "sales.products", "sales.customers", "sales.orders", "sales.order_items"];

// TEST ONLY owner connections (BYPASSRLS), to see what is really stored in
// each database, past row-level security.
async function asOwnerOf(database: "shared" | "enterprise", sql: string, params: unknown[] = []) {
  const bindings = env as unknown as { TEST_OWNER_DATABASE_URL: string; TEST_ENTERPRISE_OWNER_DATABASE_URL: string };
  const url = database === "shared" ? bindings.TEST_OWNER_DATABASE_URL : bindings.TEST_ENTERPRISE_OWNER_DATABASE_URL;
  const client = new Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  try {
    return (await client.query(sql, params)).rows;
  } finally {
    await client.end().catch(() => {});
  }
}

describe("each company's data lives in its own tier's database, and nowhere else", () => {
  it("the shared database holds no row of the enterprise company", async () => {
    for (const table of BUSINESS_TABLES) {
      const [row] = await asOwnerOf("shared", `SELECT count(*)::int AS n FROM ${table} WHERE org_id = 'org-ent'`);
      expect(row.n, table).toBe(0);
    }
  });

  it("the dedicated database holds no row of any shared company", async () => {
    for (const table of BUSINESS_TABLES) {
      const [row] = await asOwnerOf(
        "enterprise",
        `SELECT count(*)::int AS n FROM ${table} WHERE org_id IN ('org-a', 'org-b', 'org-writer')`,
      );
      expect(row.n, table).toBe(0);
    }
  });

  it("the enterprise company's tools answer from its own data", async () => {
    const summary = await callTool(asEnt, "get_sales_summary", { groupBy: "customer", limit: 50 });
    expect(summary.isError).toBeFalsy();
    expect(JSON.stringify(summary)).toContain(ENT_ONLY);
    expect(JSON.stringify(summary)).not.toContain(B_ONLY);
  });
});

describe("a shared company never reaches the enterprise company's data", () => {
  it("no tool answer for company A or B ever names the enterprise company's customer or order", async () => {
    const calls: [string, Record<string, unknown>][] = [
      ["get_sales_summary", { groupBy: "customer", limit: 50 }],
      ["list_orders", { limit: 50 }],
      ["answer_business_question", { question: "top_customers", limit: 20 }],
      ["answer_business_question", { question: "largest_orders", limit: 20 }],
      ["compare_designs", { comparison: "customer_cities" }],
    ];
    for (const who of [asA, asB]) {
      for (const [tool, args] of calls) {
        const everything = JSON.stringify(await callTool(who, tool, args));
        expect(everything, tool).not.toContain(ENT_ONLY);
        expect(everything, tool).not.toContain("SO-ENT-1");
      }
    }
  }, 60_000);

  it("guessing the enterprise customer's exact name finds nothing, with the same words as a name that doesn't exist", async () => {
    const guessed = await callTool(asA, "list_orders", { customer: ENT_ONLY });
    const madeUp = await callTool(asA, "list_orders", { customer: "No Such Shop Anywhere" });
    expect(guessed.structuredContent.totals.orders).toBe(0);
    expect(guessed.content[0].text).toBe(madeUp.content[0].text);
  });

  it("recording an order for the enterprise customer is refused", async () => {
    const result = await callTool(signedInAs({ ...USER_A, userId: "user-w", orgId: "org-writer", role: "member" }), "create_order", {
      customer: ENT_ONLY,
      items: [{ product: "Basmati Rice 5kg", quantity: 1 }],
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("Islamabad");
  });

  it("a raw query for the enterprise order number, as company A, finds nothing", async () => {
    const rows = await forTenant(USER_A, async (db) =>
      (await db.query("SELECT order_id FROM sales.orders WHERE order_number = 'SO-ENT-1'")).rows,
    );
    expect(rows).toEqual([]);
  });
});

describe("the enterprise company never reaches the shared companies' data", () => {
  it("no tool answer for the enterprise company names company B's customer or order, or company A's totals", async () => {
    for (const [tool, args] of [
      ["get_sales_summary", { groupBy: "customer", limit: 50 }],
      ["list_orders", { customer: B_ONLY }],
      ["answer_business_question", { question: "top_customers", limit: 20 }],
    ] as const) {
      const everything = JSON.stringify(await callTool(asEnt, tool, args));
      expect(everything, tool).not.toContain(B_ONLY);
      expect(everything, tool).not.toContain("SO-ZETA-1");
    }
  });
});

describe("with the WHERE clause removed, row-level security still holds in BOTH databases", () => {
  it.each(BUSINESS_TABLES)("%s, shared database, as company A: only A's rows", async (table) => {
    const rows = await forTenant(USER_A, async (db) => (await db.query(`SELECT DISTINCT org_id FROM ${table}`)).rows);
    expect(rows).toEqual([{ org_id: "org-a" }]);
  });

  it.each(BUSINESS_TABLES)("%s, dedicated database, as the enterprise company: only its rows, not the decoy's", async (table) => {
    const rows = await forTenant(ENT, async (db) => (await db.query(`SELECT DISTINCT org_id FROM ${table}`)).rows);
    expect(rows).toEqual([{ org_id: "org-ent" }]);
  });

  it("the decoy really is in the dedicated database (otherwise the test above proves nothing)", async () => {
    const [row] = await asOwnerOf("enterprise", "SELECT count(*)::int AS n FROM sales.orders WHERE org_id = 'org-decoy'");
    expect(row.n).toBeGreaterThan(0);
  });

  it("a write for another company is refused in the dedicated database too (WITH CHECK)", async () => {
    // The decoy's REAL customer id, so only the policy can stop the row (a
    // made-up id would be refused by the foreign key and hide a broken policy).
    const [decoy] = await asOwnerOf(
      "enterprise",
      "SELECT customer_id FROM sales.customers WHERE org_id = 'org-decoy' ORDER BY customer_id LIMIT 1",
    );
    const code = await forTenant(ENT, (db) =>
      db.query(
        "INSERT INTO sales.orders (org_id, order_number, customer_id, order_date) VALUES ('org-decoy', 'SO-SNEAKY-ENT', $1, current_date)",
        [decoy.customer_id],
      ),
    ).then(
      () => "written",
      (error) => (error as { code?: string }).code,
    );
    expect(code).toBe("42501");
  });
});

describe("a company routed to the wrong database by mistake still sees nothing", () => {
  it("company A sent to the dedicated database sees no rows at all", async () => {
    const rows = await forTenant({ orgId: "org-a", tier: "enterprise" }, async (db) =>
      (await db.query("SELECT count(*)::int AS n FROM sales.orders")).rows,
    );
    expect(rows).toEqual([{ n: 0 }]);
  });

  it("the enterprise company sent to the shared database sees no rows at all", async () => {
    const rows = await forTenant({ orgId: "org-ent", tier: "shared" }, async (db) =>
      (await db.query("SELECT count(*)::int AS n FROM sales.orders")).rows,
    );
    expect(rows).toEqual([{ n: 0 }]);
  });
});

describe("KV keys are per company", () => {
  it("one company's cached settings are never served to another", async () => {
    // Plant a value under the enterprise company's key, then read as company A.
    await env.SETTINGS.put(
      "org:org-ent:settings",
      JSON.stringify({ currency: "AED", fiscalYearStart: 1, salesThreshold: "1.00", monthlyTarget: "0.00", updatedAt: null }),
    );
    const a = await callTool(asA, "get_company_settings", {});
    expect(a.structuredContent.settings.currency).not.toBe("AED");
    const ent = await callTool(asEnt, "get_company_settings", {});
    expect(ent.structuredContent).toMatchObject({ source: "cache", settings: { currency: "AED" } });
  });
});
