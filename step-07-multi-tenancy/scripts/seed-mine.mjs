// npm run seed:mine -- <your company id>          → the step-07 branch (.dev.vars)
// npm run seed:mine:step07 -- <your company id>   → the step-07 branch (.dev.vars.step07)
// Add --enterprise to seed the dedicated database (ENTERPRISE_DATABASE_URL)
// instead of the shared one: for a company marked enterprise in D1's tenant
// table, since that is the database the tenant router sends it to.
//
// Copies the demo company's sales into your own company, so your signed-in
// account has data to ask about. Your company id is the organization id from
// this step's D1 (an id, not a secret). Running it twice adds nothing.
//
// It connects as the owner, not the connector. Row-level security is forced
// on the tables, but the Neon owner role has BYPASSRLS, so this script can
// read the 'demo' company's rows and write your company's in one call. (The
// connector stockroom_app can't run copy_demo_to at all.)
import pg from "pg";

const args = process.argv.slice(2);
const enterprise = args.includes("--enterprise");
const orgId = args.find((arg) => !arg.startsWith("--"));
const connectionString = enterprise ? process.env.ENTERPRISE_DATABASE_URL : process.env.DATABASE_URL;
if (!orgId || !connectionString) {
  console.error(
    "Usage: npm run seed:mine -- <your company id> [--enterprise]   " +
      "(DATABASE_URL or ENTERPRISE_DATABASE_URL comes from the env file)",
  );
  process.exit(1);
}
console.log(`Seeding the ${enterprise ? "dedicated (enterprise)" : "shared"} database.`);

const client = new pg.Client({ connectionString });
client.on("error", (error) => console.error("Postgres connection error:", error.message));
await client.connect();
try {
  await client.query("SELECT sales.copy_demo_to($1)", [orgId]);
  const { rows } = await client.query(
    `SELECT (SELECT count(*) FROM sales.customers   WHERE org_id = $1) AS customers,
            (SELECT count(*) FROM sales.products    WHERE org_id = $1) AS products,
            (SELECT count(*) FROM sales.orders      WHERE org_id = $1) AS orders,
            (SELECT count(*) FROM sales.order_items WHERE org_id = $1) AS order_items`,
    [orgId],
  );
  console.log(`Your company now has:`, rows[0]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
