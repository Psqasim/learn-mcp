// npm run seed:mine -- <your company id>          → the dev branch (.dev.vars)
// npm run seed:mine:step05 -- <your company id>   → the step-05 branch (.dev.vars.step05)
//
// Copies the demo company's sales into your own company, so your signed-in
// account has data to ask about. Your company id is the organization id from
// this step's D1 (an id, not a secret). Running it twice adds nothing.
import pg from "pg";

const orgId = process.argv[2];
const connectionString = process.env.DATABASE_URL;
if (!orgId || !connectionString) {
  console.error("Usage: npm run seed:mine -- <your company id>   (DATABASE_URL comes from the env file)");
  process.exit(1);
}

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
