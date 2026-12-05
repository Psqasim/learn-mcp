// Runs once, in Node, before any test: gives the test run a clean, real
// Postgres database. It resets the Neon `test` branch (our schemas only),
// applies every migration, then seeds the test companies. Tests run real SQL
// against the real schema. No mock: a mock can't catch a wrong SQL statement.
//
// Seeding happens here, once, and not in each test file, because test files
// may run at the same time and the database is shared by all of them.
import { readFileSync } from "node:fs";
import pg from "pg";
import { applyMigrations } from "../scripts/migrations.mjs";

// The reset drops our schemas, so it must never reach the step-07-dev or
// step-07 branch. Compare the test database's host with the hosts in the other two
// env files (pooled and direct hosts differ only by "-pooler"), and stop if
// they match. Only hosts are compared; no value is printed.
function databaseHost(connectionString: string): string {
  return new URL(connectionString).hostname.replace("-pooler", "");
}

function hostIn(file: string): string | undefined {
  try {
    const line = readFileSync(file, "utf8")
      .split("\n")
      .find((l) => l.startsWith("DATABASE_URL="));
    const value = line?.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, "");
    return value ? databaseHost(value) : undefined;
  } catch {
    return undefined; // the file doesn't exist, so there is nothing to collide with
  }
}

function refuseNonTestDatabase(connectionString: string): void {
  const testHost = databaseHost(connectionString);
  for (const file of [".dev.vars", ".dev.vars.step07"]) {
    if (hostIn(file) === testHost) {
      throw new Error(
        `TEST_DATABASE_URL points at the same database as ${file}. The tests reset their database, ` +
          "so they only run against the Neon `step-07-test` branch. Fix .dev.vars.test.",
      );
    }
  }
}

// The test companies (their ids match test/mcp-client.ts):
// - org-a: a copy of the demo company.
// - org-b: a copy of the demo company plus one customer only company B has,
//   "Zeta Only-B Store", with one very large order. If that name ever shows up
//   in company A's answers, data has leaked across companies.
// - org-empty: no sales data at all (not seeded).
// - org-writer: a copy of the demo company where the create_order tests write,
//   plus two different shops that share the name "Twin Mart", and two
//   products whose names differ only in letter case.
const SEED_SQL = [
  `SELECT sales.copy_demo_to('org-a')`,
  `SELECT sales.copy_demo_to('org-b')`,
  `SELECT sales.copy_demo_to('org-writer')`,
  `INSERT INTO sales.customers (org_id, name, email, city)
   VALUES ('org-writer', 'Twin Mart', 'north@twin-mart.example', 'Sialkot'),
          ('org-writer', 'Twin Mart', 'south@twin-mart.example', 'Sukkur')`,
  // A second product whose name differs from "Detergent 1kg" only in letter
  // case. The table's UNIQUE (org_id, name) allows it, so create_order must
  // refuse the name as ambiguous rather than pick one of the two.
  `INSERT INTO sales.products (org_id, name, category_id, list_price)
   SELECT org_id, 'DETERGENT 1KG', category_id, 999.00
   FROM sales.products WHERE org_id = 'org-writer' AND name = 'Detergent 1kg'`,
  `WITH customer AS (
     INSERT INTO sales.customers (org_id, name, email, city)
     VALUES ('org-b', 'Zeta Only-B Store', 'zeta@only-b.example', 'Hyderabad')
     RETURNING customer_id
   ), new_order AS (
     INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
     SELECT 'org-b', 'SO-ZETA-1', customer_id, date '2026-11-30' FROM customer
     RETURNING order_id
   )
   INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
   SELECT 'org-b', new_order.order_id, p.product_id, 1000, 1550.00
   FROM new_order
   JOIN sales.products AS p ON p.org_id = 'org-b' AND p.name = 'Basmati Rice 5kg'`,
  `INSERT INTO staging.flat_sales
     (org_id, order_number, order_date, customer_name, customer_email, customer_city,
      product_name, product_category, unit_price, quantity)
   VALUES ('org-b', 'SO-ZETA-1', '2026-11-30', 'Zeta Only-B Store', 'zeta@only-b.example', 'Hyderabad',
           'Basmati Rice 5kg', 'Grocery', '1550.00', '1000')`,
  // Two different shops with the same name (different emails, different
  // cities), in company B's sheet only. compare_designs must not report them
  // as one shop with two cities.
  `INSERT INTO staging.flat_sales
     (org_id, order_number, order_date, customer_name, customer_email, customer_city,
      product_name, product_category, unit_price, quantity)
   VALUES ('org-b', 'SO-TWIN-1', '2026-11-28', 'Twin Mart', 'north@twin-mart.example', 'Sialkot',
           'Sugar 1kg', 'Grocery', '160.00', '3'),
          ('org-b', 'SO-TWIN-2', '2026-11-29', 'Twin Mart', 'south@twin-mart.example', 'Sukkur',
           'Sugar 1kg', 'Grocery', '160.00', '4')`,
];

const ENTERPRISE_SEED_SQL = [
  `SELECT sales.copy_demo_to('org-ent')`,
  `SELECT sales.copy_demo_to('org-decoy')`,
  `WITH customer AS (
     INSERT INTO sales.customers (org_id, name, email, city)
     VALUES ('org-ent', 'Enterprise Only Retail', 'buyer@enterprise-only.example', 'Islamabad')
     RETURNING customer_id
   ), new_order AS (
     INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
     SELECT 'org-ent', 'SO-ENT-1', customer_id, date '2026-11-30' FROM customer
     RETURNING order_id
   )
   INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
   SELECT 'org-ent', new_order.order_id, p.product_id, 777, 1550.00
   FROM new_order
   JOIN sales.products AS p ON p.org_id = 'org-ent' AND p.name = 'Basmati Rice 5kg'`,
];

export default async function setup(): Promise<void> {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Put the Neon `test` branch's connection string in the git-ignored .dev.vars.test.",
    );
  }
  refuseNonTestDatabase(connectionString);

  // The Worker under test connects as the connector role, to the same branch.
  const appConnectionString = process.env.TEST_APP_DATABASE_URL;
  if (!appConnectionString) {
    throw new Error(
      "TEST_APP_DATABASE_URL is not set. Put the `step-07-test` branch's connection string for the role " +
        "stockroom_app in .dev.vars.test.",
    );
  }
  if (databaseHost(appConnectionString) !== databaseHost(connectionString)) {
    throw new Error("TEST_APP_DATABASE_URL and TEST_DATABASE_URL must point at the same branch (step-07-test).");
  }
  await applyMigrations(connectionString, { reset: true, log: () => {} });

  // The enterprise company's dedicated database, on the same test branch:
  // reset and migrated the same way, so both tenant databases always have the
  // same schema (TENANCY.md, "One schema everywhere"). Same branch as the
  // shared one (so the guard above covers it), but a different database.
  const enterpriseConnectionString = process.env.TEST_ENTERPRISE_DATABASE_URL;
  if (!enterpriseConnectionString) {
    throw new Error(
      "TEST_ENTERPRISE_DATABASE_URL is not set. Put the `step-07-test` branch's owner connection string for the " +
        "database stockroom_enterprise in .dev.vars.test.",
    );
  }
  if (databaseHost(enterpriseConnectionString) !== databaseHost(connectionString)) {
    throw new Error("TEST_ENTERPRISE_DATABASE_URL must point at the same branch as TEST_DATABASE_URL (step-07-test).");
  }
  if (new URL(enterpriseConnectionString).pathname === new URL(connectionString).pathname) {
    throw new Error("TEST_ENTERPRISE_DATABASE_URL must name the dedicated database, not the shared one.");
  }
  await applyMigrations(enterpriseConnectionString, { reset: true, log: () => {} });

  // Seed the dedicated database:
  // - org-ent: the enterprise company, a copy of the demo company plus one
  //   customer no other company has, "Enterprise Only Retail", with order
  //   SO-ENT-1. If that name shows up for any shared company, data has
  //   crossed between databases.
  // - org-decoy: a second company placed in the dedicated database ON PURPOSE.
  //   In production only org-ent lives here, so without a decoy a test could
  //   never tell whether row-level security works in this database or whether
  //   there was simply nothing else to see.
  const enterprise = new pg.Client({ connectionString: enterpriseConnectionString });
  enterprise.on("error", (error) => console.error("Postgres connection error:", error.message));
  await enterprise.connect();
  try {
    for (const sql of ENTERPRISE_SEED_SQL) await enterprise.query(sql);
  } finally {
    await enterprise.end();
  }

  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error("Postgres connection error:", error.message));
  await client.connect();
  try {
    for (const sql of SEED_SQL) await client.query(sql);
  } finally {
    await client.end();
  }
}
