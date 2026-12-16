// npm run isolation:staging
// Proves row-level security on the STAGING database with the role the staging
// Worker uses (stockroom_app), in a transaction that is always rolled back.
// It needs STAGING_APP_DATABASE_URL and fails, never skips, without it.
import pg from "pg";

const url = process.env.STAGING_APP_DATABASE_URL;
if (!url) {
  console.error("STAGING_APP_DATABASE_URL is not set: the isolation check cannot run.");
  process.exit(1);
}
const client = new pg.Client({ connectionString: url });
client.on("error", (error) => console.error("Postgres connection error:", error.message));

let failed = 0;
function report(name, ok) {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) failed += 1;
}
const asCompany = (org) => client.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
const count = async (name) =>
  (await client.query("SELECT count(*)::int AS n FROM inventory.categories WHERE name = $1", [name])).rows[0].n;

await client.connect();
try {
  const role = (await client.query("SELECT current_user AS name, rolbypassrls OR rolsuper AS bypass FROM pg_roles WHERE rolname = current_user")).rows[0];
  report(`the role ${role.name} cannot bypass row-level security`, role.bypass === false);

  const open = await client.query(
    `SELECT c.relname FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
      WHERE n.nspname = 'inventory' AND c.relkind = 'r' AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`,
  );
  report("every table with org_id has row-level security forced", open.rows.length === 0);

  await client.query("BEGIN");
  await asCompany("isolation-a");
  await client.query("INSERT INTO inventory.categories (org_id, name) VALUES ('isolation-a', 'only-a')");
  report("company A sees its own row", (await count("only-a")) === 1);
  await asCompany("isolation-b");
  report("company B does not see company A's row", (await count("only-a")) === 0);
  await asCompany("");
  report("with no company set nothing is visible", (await count("only-a")) === 0);

  await asCompany("isolation-b");
  await client.query("SAVEPOINT foreign_write");
  let refused = false;
  try {
    await client.query("INSERT INTO inventory.categories (org_id, name) VALUES ('isolation-a', 'from-b')");
  } catch (error) {
    refused = error.code === "42501";
  }
  await client.query("ROLLBACK TO SAVEPOINT foreign_write");
  report("company B cannot write a row for company A", refused);
} finally {
  await client.query("ROLLBACK").catch(() => {});
  await client.end();
}
if (failed > 0) process.exit(1);
