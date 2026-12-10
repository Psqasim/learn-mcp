// npm run embed -- <company id> <policy set> [--enterprise]
// npm run embed:step08 -- <company id> <policy set> [--enterprise]   (.dev.vars.step08)
//
//   <company id>   the organization id from this step's D1 (an id, not a secret)
//   <policy set>   a folder in policies/: "shared" or "enterprise"
//   --enterprise   load into the dedicated database (ENTERPRISE_DATABASE_URL),
//                  for a company marked enterprise in D1's tenant table: that
//                  is the database the tenant router sends it to.
//
// Splits each policy document into one passage per numbered rule, embeds the
// passages and the company's product descriptions with the real model
// (@cf/baai/bge-m3, 1,024 numbers each, over Workers AI's REST API), and
// stores them for that company. Running it again replaces the same documents.
//
// It runs on your machine and needs two values in the git-ignored env file it
// was started with (named so Wrangler never mistakes them for its own):
//   WORKERS_AI_ACCOUNT_ID   your Cloudflare account id (not a secret)
//   WORKERS_AI_API_TOKEN    an API token with the "Workers AI" permission
// Neither is ever printed, and no connection string or token is logged.
import pg from "pg";
import { embedViaRest } from "../lib/embedding.mjs";
import { loadCompanyContent } from "./load-company-content.mjs";

const args = process.argv.slice(2);
const enterprise = args.includes("--enterprise");
const [orgId, policySet] = args.filter((arg) => !arg.startsWith("--"));
const connectionString = enterprise ? process.env.ENTERPRISE_DATABASE_URL : process.env.DATABASE_URL;
if (!orgId || !policySet || !connectionString) {
  console.error(
    "Usage: npm run embed -- <company id> <policy set: shared|enterprise> [--enterprise]   " +
      "(DATABASE_URL or ENTERPRISE_DATABASE_URL comes from the env file)",
  );
  process.exit(1);
}
console.log(`Loading the "${policySet}" policies into the ${enterprise ? "dedicated (enterprise)" : "shared"} database.`);

const client = new pg.Client({ connectionString });
client.on("error", (error) => console.error("Postgres connection error:", error.message));
await client.connect();
try {
  const counts = await loadCompanyContent(client, {
    orgId,
    policySet,
    embedTexts: (texts) =>
      embedViaRest(texts, {
        accountId: process.env.WORKERS_AI_ACCOUNT_ID,
        apiToken: process.env.WORKERS_AI_API_TOKEN,
      }),
  });
  console.log("Loaded:", counts);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
