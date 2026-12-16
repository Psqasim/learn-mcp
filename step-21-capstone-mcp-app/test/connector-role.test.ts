// The Worker's database user is the least-privilege connector role, never the
// owner. Runs through the real HYPERDRIVE binding against the test database.
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";

describe("the connector role", () => {
  it("is who the Worker connects as, and it can't skip row-level security", async () => {
    const [role] = await withDb("shared", async (db) => {
      const result = await db.query(
        `SELECT current_user AS name, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb
           FROM pg_roles WHERE rolname = current_user`,
      );
      return result.rows;
    });
    expect(role).toEqual({
      name: "stockroom_app",
      rolsuper: false,
      rolbypassrls: false, // with BYPASSRLS, every policy would be skipped
      rolcreaterole: false,
      rolcreatedb: false,
    });
  });

  it("is not a member of neon_superuser", async () => {
    const [row] = await withDb("shared", async (db) => {
      const result = await db.query(`SELECT pg_has_role(current_user, 'neon_superuser', 'member') AS member`);
      return result.rows;
    });
    expect(row.member).toBe(false);
  });

  it("can't change the schema", async () => {
    const error = await withDb("shared", (db) => db.query("CREATE TABLE inventory.should_not_exist (id int)")).catch((e) => e);
    expect(error.code).toBe("42501"); // insufficient_privilege
  });

  it("can't run the owner's seed function", async () => {
    const error = await withDb("shared", (db) => db.query("SELECT inventory.copy_demo_to('org-x')")).catch((e) => e);
    expect(error.code).toBe("42501");
  });

  it("can't delete or truncate anything, and can't edit the stock history", async () => {
    for (const sql of [
      "DELETE FROM inventory.stock_movements",
      "UPDATE inventory.stock_movements SET quantity = quantity",
      "TRUNCATE inventory.products",
      "DELETE FROM inventory.purchase_orders",
      "DELETE FROM inventory.audit_log",
    ]) {
      const error = await withDb("shared", (db) => db.query(sql)).catch((e) => e);
      expect(error.code, sql).toBe("42501");
    }
  });
});
