// npm run explain:search
//
// Shows HOW Postgres runs the policy search, before and after an HNSW index,
// so the decision about an index rests on a plan and not on a guess.
//
// It uses the TEST database only (stockroom_test, in .dev.vars.test): it
// refuses any database whose name doesn't end in "_test". It creates the index
// as the owner, explains the search as the connector role stockroom_app (so
// row-level security is in force, as in production), then drops the index, so
// the database ends as it began. It prints query plans and row counts, never
// a vector, a company's text or a connection string.
import pg from "pg";

const ownerUrl = process.env.TEST_DATABASE_URL;
const appUrl = process.env.TEST_APP_DATABASE_URL;
if (!ownerUrl || !appUrl) {
  console.error("TEST_DATABASE_URL and TEST_APP_DATABASE_URL must be set in .dev.vars.test.");
  process.exit(1);
}
for (const url of [ownerUrl, appUrl]) {
  if (!new URL(url).pathname.replace(/^\//, "").endsWith("_test")) {
    console.error("This script only runs against a test database (name ending in _test).");
    process.exit(1);
  }
}

const COMPANY = "org-a";
const INDEX = "policy_passages_embedding_hnsw_demo";

const owner = new pg.Client({ connectionString: ownerUrl });
const app = new pg.Client({ connectionString: appUrl });
for (const client of [owner, app]) client.on("error", (error) => console.error("Postgres connection error:", error.message));
await owner.connect();
await app.connect();

try {
  const counts = await owner.query(
    `SELECT count(*) FILTER (WHERE org_id = $1) AS this_company, count(*) AS all_companies FROM sales.policy_passages`,
    [COMPANY],
  );
  console.log(`Passages: ${counts.rows[0].this_company} for ${COMPANY}, ${counts.rows[0].all_companies} in the whole table.\n`);

  // A real question vector: the first passage's own, taken as the owner.
  const vectorRow = await owner.query("SELECT embedding::text AS v FROM sales.policy_passages WHERE org_id = $1 ORDER BY line LIMIT 1", [COMPANY]);
  const questionVector = vectorRow.rows[0].v;

  // The same SQL as src/search.ts, inside a transaction with the company set,
  // as forTenant does. `options` are session settings for that transaction only.
  async function explain(label, options = []) {
    await app.query("BEGIN");
    try {
      await app.query("SELECT set_config('app.tenant_id', $1, true)", [COMPANY]);
      for (const option of options) await app.query(option);
      const { rows } = await app.query(
        `EXPLAIN (ANALYZE, BUFFERS)
         SELECT p.document_id, d.title, p.line, p.content, 1 - (p.embedding <=> $2::vector) AS similarity
           FROM sales.policy_passages AS p
           JOIN sales.policy_documents AS d ON d.org_id = p.org_id AND d.document_id = p.document_id
          WHERE p.org_id = $1
          ORDER BY p.embedding <=> $2::vector
          LIMIT 3`,
        [COMPANY, questionVector],
      );
      console.log(`--- ${label}`);
      // Postgres prints the question's vector inside the plan; hide it.
      for (const row of rows) console.log("  " + String(row["QUERY PLAN"]).replace(/'\[[^']*\]'::vector/g, "'<vector>'::vector"));
      console.log("");
    } finally {
      await app.query("ROLLBACK");
    }
  }

  await explain("BEFORE: no vector index");

  await owner.query(`CREATE INDEX ${INDEX} ON sales.policy_passages USING hnsw (embedding vector_cosine_ops)`);
  await owner.query("ANALYZE sales.policy_passages");
  try {
    await explain("AFTER: HNSW index exists, the planner chooses");
    await explain("AFTER: HNSW index exists, sequential scans switched off (to see that the index CAN be used)", [
      "SET LOCAL enable_seqscan = off",
    ]);
  } finally {
    await owner.query(`DROP INDEX IF EXISTS sales.${INDEX}`);
  }
  console.log("The demo index was dropped again.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await owner.end();
  await app.end();
}
