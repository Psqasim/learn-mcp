// Runs once, in Node, before any test: gives the test run a clean, real
// Postgres database. It resets the test database (our schemas only), applies
// every migration, then seeds the test companies. Tests run real SQL against
// the real schema. No mock: a mock can't catch a wrong SQL statement.
//
// Seeding happens here, once, and not in each test file, because test files
// may run at the same time and the database is shared by all of them.
import { readFileSync } from "node:fs";
import pg from "pg";
import { applyMigrations } from "../scripts/migrations.mjs";

// The reset drops our schemas, so it must never reach the live database. The
// test database (inventory_test) lives on the same Neon project as the live one
// (neondb), so the host alone can't tell them apart: a database is its host AND
// its name. Two checks, and no value is ever printed:
// 1. a test database's name must end in "_test";
// 2. it must not be the database named in .dev.vars.
function databaseIdentity(connectionString: string): string {
  const url = new URL(connectionString);
  return `${url.hostname.replace("-pooler", "")}/${url.pathname.replace(/^\//, "")}`;
}

function liveDatabasesIn(file: string): string[] {
  try {
    return readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.startsWith("DATABASE_URL="))
      .map((l) => l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, ""))
      .filter((value) => value.length > 0)
      .map(databaseIdentity);
  } catch {
    return []; // the file doesn't exist, so there is nothing to collide with
  }
}

function refuseNonTestDatabase(name: string, connectionString: string): void {
  if (!new URL(connectionString).pathname.replace(/^\//, "").endsWith("_test")) {
    throw new Error(`${name} must name a test database (inventory_test). The tests reset their database. Fix .dev.vars.test.`);
  }
  if (liveDatabasesIn(".dev.vars").includes(databaseIdentity(connectionString))) {
    throw new Error(
      `${name} points at the same database as .dev.vars. The tests reset their database, so they only run against the test database.`,
    );
  }
}

// The test companies (their ids match test/mcp-client.ts):
// - org-a: a copy of the demo company.
// - org-b: a copy of the demo company plus one supplier, product and purchase
//   order only company B has ("Zeta Only-B Supplies", ZETA-ONLY-B, PO-ZETA-1).
//   If any of them ever shows up in company A's answers, data has leaked.
// - org-empty: no inventory at all (not seeded).
// - org-writer: a copy of the demo company where the write tests change things.
// The business tests use the Team plan, so a plan limit never gets in their way;
// test/billing.test.ts uses companies of its own.
const SEED_SQL = [
  `INSERT INTO inventory.company_plan (org_id, plan)
   SELECT o, 'team' FROM unnest(ARRAY['org-a','org-b','org-writer','org-empty','org-x','org-limit','org-other','org-sec','org-sec-other']) AS o`,
  `SELECT inventory.copy_demo_to('org-a')`,
  `SELECT inventory.copy_demo_to('org-b')`,
  `WITH supplier AS (
     INSERT INTO inventory.suppliers (org_id, name, email, lead_time_days, payment_terms, return_policy)
     VALUES ('org-b', 'Zeta Only-B Supplies', 'zeta@only-b.example', 2, 'Net 10', 'No returns') RETURNING supplier_id
   ), product AS (
     INSERT INTO inventory.products (org_id, sku, name, category_id, supplier_id, unit_cost, reorder_point, reorder_qty)
     SELECT 'org-b', 'ZETA-ONLY-B', 'Zeta Exclusive Item', c.category_id, supplier.supplier_id, 77.00, 5, 50
       FROM supplier, inventory.categories c WHERE c.org_id = 'org-b' AND c.name = 'Grocery' RETURNING product_id, supplier_id
   ), movement AS (
     INSERT INTO inventory.stock_movements (org_id, product_id, quantity, kind, reference, created_by)
     SELECT 'org-b', product_id, 1000, 'receipt', 'zeta', 'test-seed' FROM product RETURNING movement_id
   ), po AS (
     INSERT INTO inventory.purchase_orders (org_id, po_number, supplier_id, status, note, created_by)
     SELECT 'org-b', 'PO-ZETA-1', supplier_id, 'draft', 'only company B', 'test-seed' FROM product RETURNING po_id
   )
   INSERT INTO inventory.purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost)
   SELECT 'org-b', po.po_id, 1, product.product_id, 500, 77.00 FROM po, product`,
  `INSERT INTO inventory.audit_log (org_id, user_id, tool, outcome, request_id)
   VALUES ('org-a', 'test-seed', 'get_stock_levels', 'ok', 'seed'), ('org-b', 'test-seed', 'get_stock_levels', 'ok', 'seed')`,
  `INSERT INTO inventory.company_settings (org_id, updated_by) VALUES ('org-a', 'test-seed'), ('org-b', 'test-seed')`,
  `SELECT inventory.copy_demo_to('org-writer')`,
  `SELECT inventory.copy_demo_to('org-sec')`,
];

export default async function setup(): Promise<void> {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) {
    throw new Error("TEST_DATABASE_URL is not set. Put the owner's connection string for inventory_test in the git-ignored .dev.vars.test.");
  }
  refuseNonTestDatabase("TEST_DATABASE_URL", connectionString);

  // The Worker under test connects as the connector role, to the same database.
  const appConnectionString = process.env.TEST_APP_DATABASE_URL;
  if (!appConnectionString) {
    throw new Error("TEST_APP_DATABASE_URL is not set. Put the connection string for the role stockroom_app and the database inventory_test in .dev.vars.test.");
  }
  if (databaseIdentity(appConnectionString) !== databaseIdentity(connectionString)) {
    throw new Error("TEST_APP_DATABASE_URL and TEST_DATABASE_URL must point at the same database (inventory_test).");
  }
  await applyMigrations(connectionString, { reset: true, log: () => {} });

  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error("Postgres connection error:", error.message));
  await client.connect();
  try {
    for (const sql of SEED_SQL) await client.query(sql);
  } finally {
    await client.end();
  }
}
