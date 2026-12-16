// The database access (src/db.ts): every query runs in a transaction that
// names the company first, as the connector role, so row-level security works.
// Runs against the real Neon test database inventory_test.
import { describe, expect, it } from "vitest";
import { forTenant, withDb } from "../../src/db";

const A = { orgId: "org-a", tier: "shared" } as const;

describe("forTenant", () => {
  it("reaches the test database as the connector role, never the owner", async () => {
    const [row] = await forTenant(A, async (db) =>
      (await db.query("SELECT current_database() AS name, current_user AS role")).rows,
    );
    expect(row).toEqual({ name: "inventory_test", role: "stockroom_app" });
  });

  it("inside forTenant the company setting is the caller's company", async () => {
    const org = await forTenant(A, async (db) => (await db.query("SELECT current_setting('app.tenant_id', true) AS org")).rows[0].org);
    expect(org).toBe("org-a");
  });

  it("without forTenant no company is set, so row-level security shows no rows", async () => {
    const [row] = await withDb("shared", async (db) =>
      (
        await db.query(
          "SELECT coalesce(current_setting('app.tenant_id', true), '') AS org, (SELECT count(*)::int FROM inventory.products) AS products",
        )
      ).rows,
    );
    expect(row).toEqual({ org: "", products: 0 });
  });

  it("a failed transaction is rolled back: nothing it wrote stays", async () => {
    await forTenant(A, async (db) => {
      await db.query("INSERT INTO inventory.categories (org_id, name) VALUES ('org-a', 'Rolled back')");
      throw new Error("boom");
    }).catch(() => {});
    const rows = await forTenant(A, async (db) => (await db.query("SELECT 1 FROM inventory.categories WHERE name = 'Rolled back'")).rows);
    expect(rows).toEqual([]);
  });
});
