// The tenant router (src/db.ts): each tier reaches its own database, and the
// dedicated database gets the same per-transaction company setting, so
// row-level security works there too. Runs against the real Neon test
// databases: stockroom_test (shared) and stockroom_enterprise_test.
import { describe, expect, it } from "vitest";
import { forTenant, withDb } from "../../src/db";

const SHARED = { orgId: "org-a", tier: "shared" } as const;
const ENTERPRISE = { orgId: "org-ent", tier: "enterprise" } as const;

async function currentDatabase(tenant: typeof SHARED | typeof ENTERPRISE): Promise<string> {
  return forTenant(tenant, async (db) => (await db.query("SELECT current_database() AS name")).rows[0].name);
}

describe("forTenant routes each company to its tier's database", () => {
  it("a shared-tier company reaches the shared database", async () => {
    expect(await currentDatabase(SHARED)).toBe("stockroom_test");
  });

  it("an enterprise-tier company reaches its dedicated database", async () => {
    expect(await currentDatabase(ENTERPRISE)).toBe("stockroom_enterprise_test");
  });

  it("both databases are reached as the connector role, never the owner", async () => {
    for (const tenant of [SHARED, ENTERPRISE]) {
      const role = await forTenant(tenant, async (db) => (await db.query("SELECT current_user AS name")).rows[0].name);
      expect(role, tenant.tier).toBe("stockroom_app");
    }
  });
});

describe("the company is set for one transaction, in both databases", () => {
  it("inside forTenant the company setting is the caller's company", async () => {
    for (const tenant of [SHARED, ENTERPRISE]) {
      const setting = await forTenant(
        tenant,
        async (db) => (await db.query("SELECT current_setting('app.tenant_id', true) AS org")).rows[0].org,
      );
      expect(setting, tenant.tier).toBe(tenant.orgId);
    }
  });

  it("without forTenant no company is set, so row-level security shows no rows", async () => {
    for (const tier of ["shared", "enterprise"] as const) {
      const [row] = await withDb(tier, async (db) =>
        (
          await db.query(
            "SELECT coalesce(current_setting('app.tenant_id', true), '') AS org, (SELECT count(*)::int FROM sales.orders) AS orders",
          )
        ).rows,
      );
      expect(row, tier).toEqual({ org: "", orders: 0 });
    }
  });

  it("row-level security is forced on every business and staging table in both databases, and they match", async () => {
    const tablesIn = (tenant: typeof SHARED | typeof ENTERPRISE) =>
      forTenant(tenant, async (db) =>
        (
          await db.query(
            `SELECT n.nspname || '.' || c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
               FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname IN ('sales', 'staging') AND c.relkind = 'r'
              ORDER BY 1`,
          )
        ).rows as { name: string; enabled: boolean; forced: boolean }[],
      );
    const shared = await tablesIn(SHARED);
    const enterprise = await tablesIn(ENTERPRISE);

    // The same tables exist in both, staging included, so the migrations
    // reached the dedicated database in full.
    expect(enterprise.map((t) => t.name)).toEqual(shared.map((t) => t.name));
    expect(enterprise.some((t) => t.name.startsWith("staging."))).toBe(true);
    for (const table of [...shared, ...enterprise]) {
      expect(table, table.name).toMatchObject({ enabled: true, forced: true });
    }
  });
});
