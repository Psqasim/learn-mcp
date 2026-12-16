// npm run seed -- <orgId>
//
// Gives a real company (its id comes from D1: SELECT id, name FROM organization)
// a copy of the demo stockroom, so the first sign-in has something to ask about.
// Running it twice adds nothing. Uses the owner's DATABASE_URL from .dev.vars.
import pg from "pg";

const orgId = process.argv[2];
if (!orgId || !process.env.DATABASE_URL) {
  console.error("Usage: npm run seed -- <orgId>   (DATABASE_URL comes from .dev.vars)");
  process.exit(1);
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
client.on("error", (error) => console.error("Postgres connection error:", error.message));
await client.connect();
try {
  await client.query("INSERT INTO inventory.company_plan (org_id, plan) VALUES ($1, 'free') ON CONFLICT DO NOTHING", [orgId]);
  await client.query("SELECT inventory.copy_demo_to($1)", [orgId]);
  const { rows } = await client.query("SELECT count(*)::int AS products FROM inventory.products WHERE org_id = $1", [orgId]);
  console.log(`Company ${orgId} now has ${rows[0].products} products.`);
} finally {
  await client.end();
}
