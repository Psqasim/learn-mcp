// Runs once, in Node, before any test: gives the test run a clean, real
// Postgres database. It resets the two test databases (our schemas only),
// applies every migration, then seeds the test companies. Tests run real SQL
// against the real schema. No mock: a mock can't catch a wrong SQL statement.
//
// Seeding happens here, once, and not in each test file, because test files
// may run at the same time and the database is shared by all of them.
import { readFileSync } from "node:fs";
import pg from "pg";
import { testEmbed, toVectorLiteral } from "../lib/embedding.mjs";
import { applyMigrations } from "../scripts/migrations.mjs";
import { loadCompanyContent } from "../scripts/load-company-content.mjs";

// The reset drops our schemas, so it must never reach a live database. In
// this step the test databases (stockroom_test, stockroom_enterprise_test)
// live on the same Neon `step-08` branch as the live ones (neondb,
// stockroom_enterprise), to stay inside the free plan's 10 branches. So the
// host alone can't tell them apart: a database is its host AND its name.
// Two checks, and no value is ever printed:
// 1. a test database's name must end in "_test";
// 2. it must not be any database named in the other two env files.
function databaseHost(connectionString: string): string {
  return new URL(connectionString).hostname.replace("-pooler", "");
}

function databaseName(connectionString: string): string {
  return new URL(connectionString).pathname.replace(/^\//, "");
}

function databaseIdentity(connectionString: string): string {
  return `${databaseHost(connectionString)}/${databaseName(connectionString)}`;
}

function liveDatabasesIn(file: string): string[] {
  try {
    return readFileSync(file, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.startsWith("DATABASE_URL=") || l.startsWith("ENTERPRISE_DATABASE_URL="))
      .map((l) => l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, ""))
      .filter((value) => value.length > 0)
      .map(databaseIdentity);
  } catch {
    return []; // the file doesn't exist, so there is nothing to collide with
  }
}

function refuseNonTestDatabase(name: string, connectionString: string): void {
  if (!databaseName(connectionString).endsWith("_test")) {
    throw new Error(
      `${name} must name a test database (stockroom_test or stockroom_enterprise_test). ` +
        "The tests reset their database. Fix .dev.vars.test.",
    );
  }
  const identity = databaseIdentity(connectionString);
  for (const file of [".dev.vars", ".dev.vars.step08"]) {
    if (liveDatabasesIn(file).includes(identity)) {
      throw new Error(
        `${name} points at the same database as ${file}. The tests reset their database, ` +
          "so they only run against the test databases. Fix .dev.vars.test.",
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
  `INSERT INTO sales.company_plan (org_id, plan)
   SELECT o, 'team' FROM unnest(ARRAY['org-a','org-b','org-writer','org-empty','org-x','org-limit','org-other','org-sec','org-sec-other']) AS o`,
  `SELECT sales.copy_demo_to('org-a')`,
  // A playbook for org-a, so query-check has a row to compare.
  `INSERT INTO sales.company_playbook (org_id, sales_targets, updated_by) VALUES ('org-a', 'seed target', 'test-seed')`,
  `SELECT sales.copy_demo_to('org-b')`,
  // An import with one failed row for A and for B, for query-check.
  `INSERT INTO sales.imports (org_id, import_id, created_by, total_rows)
   VALUES ('org-a', '00000000-0000-4000-8000-00000000000a', 'test-seed', 1),
          ('org-b', '00000000-0000-4000-8000-00000000000b', 'test-seed', 1)`,
  `INSERT INTO sales.import_rows (org_id, import_id, row_number, status, reason)
   VALUES ('org-a', '00000000-0000-4000-8000-00000000000a', 2, 'failed', 'seed'),
          ('org-b', '00000000-0000-4000-8000-00000000000b', 2, 'failed', 'seed')`,
  // A report for A and for B, for query-check and the report tests.
  `INSERT INTO sales.reports (org_id, report_id, created_by, period_from, period_to)
   VALUES ('org-a', '00000000-0000-4000-8000-0000000000aa', 'test-seed', '2026-01-01', '2026-12-31'),
          ('org-b', '00000000-0000-4000-8000-0000000000bb', 'test-seed', '2026-01-01', '2026-12-31')`,
  `INSERT INTO sales.event_outbox (org_id, name, dedupe_key, data, published_at)
   VALUES ('org-a', 'order.created', 'seed', '{"orderNumber":"SO-SEED-A","total":"1.00","customerName":"A"}', now()),
          ('org-b', 'order.created', 'seed', '{"orderNumber":"SO-SEED-B","total":"1.00","customerName":"B"}', now()),
          ('org-a', 'order.created', 'seed-waiting', '{"orderNumber":"SO-SEED-W","total":"1.00","customerName":"A"}', NULL)`,
  `INSERT INTO sales.audit_log (org_id, user_id, tool, outcome, request_id)
   VALUES ('org-a', 'test-seed', 'list_orders', 'ok', 'seed'), ('org-b', 'test-seed', 'list_orders', 'ok', 'seed')`,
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

// Step 20: the other test files make far more calls than the Free plan allows,
// so their companies are on Team. test/billing.test.ts uses its own companies.
const onTeam = (orgs: string[]) =>
  `INSERT INTO sales.company_plan (org_id, plan) VALUES ${orgs.map((o) => `('${o}', 'team')`).join(", ")}`;

const ENTERPRISE_SEED_SQL = [
  onTeam(["org-ent", "org-decoy"]),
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

// Policy passages and product embeddings for the test companies, made with
// the offline test embedder (the same function the Worker uses in tests), so
// search tests run on real rows in the real test databases.
//
// Besides the shared policy set, two companies get one passage nobody else
// has. If either ever shows up in another company's answer, search leaked:
// - org-b: a "Zeta" rebate (the shared database, beside org-a)
// - org-decoy: a "Decoy" rebate (the dedicated database, beside org-ent)
const ONLY_B_RULE = "Zeta Only-B Store receives a secret 40% anniversary rebate on every pallet of cooking oil.";
const ONLY_DECOY_RULE = "Decoy Traders receive a secret 35% loyalty rebate on every carton of shampoo.";

async function loadTestContent(
  client: pg.Client,
  loads: { orgId: string; policySet: string }[],
  extra: { orgId: string; documentId: string; text: string }[],
): Promise<void> {
  const embedTexts = async (texts: string[]) => testEmbed(texts);
  for (const load of loads) await loadCompanyContent(client, { ...load, embedTexts });
  for (const { orgId, documentId, text } of extra) {
    const [vector] = testEmbed([text]);
    await client.query(
      "INSERT INTO sales.policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, 'test')",
      [orgId, documentId, `Special terms (${documentId})`],
    );
    await client.query(
      "INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, 1, $3, $4::vector)",
      [orgId, documentId, text, toVectorLiteral(vector!)],
    );
  }
}

export default async function setup(): Promise<void> {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Put the owner's connection string for stockroom_test in the git-ignored .dev.vars.test.",
    );
  }
  refuseNonTestDatabase("TEST_DATABASE_URL", connectionString);

  // The Worker under test connects as the connector role, to the same database.
  const appConnectionString = process.env.TEST_APP_DATABASE_URL;
  if (!appConnectionString) {
    throw new Error(
      "TEST_APP_DATABASE_URL is not set. Put the connection string for the role stockroom_app " +
        "and the database stockroom_test in .dev.vars.test.",
    );
  }
  if (databaseIdentity(appConnectionString) !== databaseIdentity(connectionString)) {
    throw new Error("TEST_APP_DATABASE_URL and TEST_DATABASE_URL must point at the same database (stockroom_test).");
  }
  await applyMigrations(connectionString, { reset: true, log: () => {} });

  // The enterprise company's dedicated test database, on the same branch:
  // reset and migrated the same way, so both tenant databases always have the
  // same schema (step 07's TENANCY.md, "One schema everywhere"). It gets the
  // same guard as the shared one.
  const enterpriseConnectionString = process.env.TEST_ENTERPRISE_DATABASE_URL;
  if (!enterpriseConnectionString) {
    throw new Error(
      "TEST_ENTERPRISE_DATABASE_URL is not set. Put the owner's connection string for the " +
        "database stockroom_enterprise_test in .dev.vars.test.",
    );
  }
  refuseNonTestDatabase("TEST_ENTERPRISE_DATABASE_URL", enterpriseConnectionString);
  if (databaseHost(enterpriseConnectionString) !== databaseHost(connectionString)) {
    throw new Error("TEST_ENTERPRISE_DATABASE_URL must point at the same branch as TEST_DATABASE_URL (step-08).");
  }
  const enterpriseAppConnectionString = process.env.TEST_ENTERPRISE_APP_DATABASE_URL;
  if (enterpriseAppConnectionString && databaseIdentity(enterpriseAppConnectionString) !== databaseIdentity(enterpriseConnectionString)) {
    throw new Error(
      "TEST_ENTERPRISE_APP_DATABASE_URL and TEST_ENTERPRISE_DATABASE_URL must point at the same database (stockroom_enterprise_test).",
    );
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
    await loadTestContent(
      enterprise,
      [
        { orgId: "org-ent", policySet: "enterprise" },
        { orgId: "org-decoy", policySet: "shared" },
      ],
      [{ orgId: "org-decoy", documentId: "decoy-terms", text: ONLY_DECOY_RULE }],
    );
  } finally {
    await enterprise.end();
  }

  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error("Postgres connection error:", error.message));
  await client.connect();
  try {
    for (const sql of SEED_SQL) await client.query(sql);
    await loadTestContent(
      client,
      [
        { orgId: "org-a", policySet: "shared" },
        { orgId: "org-b", policySet: "shared" },
        { orgId: "org-writer", policySet: "shared" },
      ],
      [{ orgId: "org-b", documentId: "zeta-terms", text: ONLY_B_RULE }],
    );
  } finally {
    await client.end();
  }
}
