// npm run isolation:staging   (step 18)
// Tenant isolation, checked on the database a release is staged on, as the
// connector role the deployed Worker signs in as (stockroom_app, through
// Hyperdrive). The unit-test suite proves the rules on a throwaway Postgres;
// this proves they hold on STAGING's own database, with its own role, grants
// and data, before anyone approves production.
//
// It changes nothing: everything runs in one transaction that is always rolled
// back, and the two write attempts are the kind that must be refused.
//
// Needs: STAGING_APP_DATABASE_URL (the connector role's connection string for
// the staging database, direct host), STAGING_ORG_A and STAGING_ORG_B (two
// companies that both have data; ids, not secrets). Missing values fail the
// check: a skipped isolation check must never look like a pass.
import pg from "pg";

const { STAGING_APP_DATABASE_URL, STAGING_ORG_A, STAGING_ORG_B } = process.env;
if (!STAGING_APP_DATABASE_URL || !STAGING_ORG_A || !STAGING_ORG_B || STAGING_ORG_A === STAGING_ORG_B) {
  console.error("FAIL isolation check not run: set STAGING_APP_DATABASE_URL and two different STAGING_ORG_A / STAGING_ORG_B.");
  process.exit(1);
}

let failed = 0;
function report(ok, name, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

const client = new pg.Client({ connectionString: STAGING_APP_DATABASE_URL });
await client.connect();
try {
  // The role itself: no way past row-level security.
  const role = (await client.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")).rows[0];
  report(role && !role.rolsuper && !role.rolbypassrls, "connector role cannot bypass row-level security");

  // Every table that holds a company's rows has row-level security forced on.
  const tables = (
    await client.query(`
      SELECT n.nspname AS schema, c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN information_schema.columns col
        ON col.table_schema = n.nspname AND col.table_name = c.relname AND col.column_name = 'org_id'
      WHERE c.relkind = 'r' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY 1, 2`)
  ).rows;
  report(tables.length > 0, "tables with an org_id column found", `${tables.length}`);
  const unforced = tables.filter((t) => !t.enabled || !t.forced).map((t) => t.name);
  report(unforced.length === 0, "row-level security is enabled and forced on every one", unforced.join(", "));

  const q = (t) => `${pg.escapeIdentifier(t.schema)}.${pg.escapeIdentifier(t.name)}`;
  const as = async (org, work) => {
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
      return await work();
    } finally {
      await client.query("ROLLBACK");
    }
  };

  const pairs = [
    ["A", STAGING_ORG_A, STAGING_ORG_B],
    ["B", STAGING_ORG_B, STAGING_ORG_A],
  ];
  for (const [label, own, other] of pairs) {
    const seen = await as(own, async () => {
      const rows = [];
      for (const t of tables) {
        const r = await client.query(
          `SELECT count(*)::int AS total, count(*) FILTER (WHERE org_id <> $1)::int AS foreign,
                  count(*) FILTER (WHERE org_id = $2)::int AS theirs FROM ${q(t)}`,
          [own, other],
        );
        rows.push({ table: t.name, ...r.rows[0] });
      }
      return rows;
    });
    const total = seen.reduce((sum, r) => sum + r.total, 0);
    report(total > 0, `company ${label} sees its own rows`, `${total} rows over ${tables.length} tables`);
    const leaks = seen.filter((r) => r.foreign > 0 || r.theirs > 0).map((r) => r.table);
    report(leaks.length === 0, `company ${label} sees no row of the other company in any table`, leaks.join(", "));
  }

  // No company set: a request with no tenant must see nothing at all.
  await client.query("BEGIN");
  let visible = 0;
  try {
    for (const t of tables) visible += (await client.query(`SELECT count(*)::int AS n FROM ${q(t)}`)).rows[0].n;
  } finally {
    await client.query("ROLLBACK");
  }
  report(visible === 0, "with no company set, nothing is visible", `${visible} rows`);

  // Writes across the line. Each attempt is made inside a savepoint, and the
  // whole transaction is rolled back, so nothing is ever kept.
  const orders = tables.find((t) => t.name === "orders");
  if (orders) {
    const attempt = (org, sql, params) =>
      as(org, async () => {
        await client.query("SAVEPOINT attempt");
        try {
          const result = await client.query(sql, params);
          return { ok: true, rows: result.rowCount };
        } catch (error) {
          await client.query("ROLLBACK TO SAVEPOINT attempt");
          return { ok: false, code: error.code, message: error.message };
        }
      });
    // The connector may insert orders (that is create_order). Inserting one that
    // belongs to the OTHER company must be stopped by the row-level policy.
    const forged = await attempt(
      STAGING_ORG_A,
      `INSERT INTO ${q(orders)} (org_id, order_number, customer_id, order_date) VALUES ($1, 'ISOLATION-CHECK', 1, current_date)`,
      [STAGING_ORG_B],
    );
    report(
      !forged.ok && /row-level security/i.test(forged.message),
      "company A cannot insert an order into company B (stopped by the row-level policy)",
      forged.ok ? "it was allowed" : forged.message,
    );
    // The connector has no UPDATE or DELETE on orders at all (least privilege).
    // Either way a change to the other company's orders must not happen.
    const moved = await attempt(STAGING_ORG_A, `UPDATE ${q(orders)} SET org_id = $1 WHERE org_id = $2`, [STAGING_ORG_B, STAGING_ORG_A]);
    report(!moved.ok || moved.rows === 0, "company A cannot move its orders to company B", moved.ok ? `${moved.rows} rows` : `refused (${moved.code})`);
    const deleted = await attempt(STAGING_ORG_A, `DELETE FROM ${q(orders)} WHERE org_id = $1`, [STAGING_ORG_B]);
    report(!deleted.ok || deleted.rows === 0, "company A cannot delete company B's orders", deleted.ok ? `${deleted.rows} rows` : `refused (${deleted.code})`);
  } else {
    report(false, "the orders table exists");
  }
} finally {
  await client.end();
}

if (failed > 0) {
  console.log(`${failed} isolation check(s) failed`);
  process.exit(1);
}
console.log("All isolation checks passed on the staging database");
