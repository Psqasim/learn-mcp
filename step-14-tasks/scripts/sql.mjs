// npm run sql -- db/demo/anomalies.sql
//
// Runs each statement of a SQL file against the dev branch and prints the
// results, for learning. Everything runs inside ONE transaction that is always
// rolled back at the end, so a demo UPDATE or DELETE never changes real data.
// Each statement gets a savepoint, so a statement that fails (an insert
// anomaly, for example) is shown and the next one still runs.
import { readFile } from "node:fs/promises";
import pg from "pg";

const file = process.argv[2];
const connectionString = process.env.DATABASE_URL;
if (!file || !connectionString) {
  console.error("Usage: npm run sql -- <file.sql>   (DATABASE_URL comes from .dev.vars)");
  process.exit(1);
}

// Statements are separated by a semicolon at the end of a line. Comment lines
// starting with "--" are printed as headings, so the output reads like the file.
const statements = (await readFile(file, "utf8"))
  .split(/;\s*\n/)
  .map((s) => s.trim())
  .filter((s) => s.replace(/^--.*$/gm, "").trim() !== "");

const client = new pg.Client({ connectionString });
client.on("error", (error) => console.error("Postgres connection error:", error.message));
await client.connect();

try {
  await client.query("BEGIN");
  for (const statement of statements) {
    const comments = statement.match(/^--.*$/gm) ?? [];
    const sql = statement.replace(/^--.*$/gm, "").trim();
    console.log("\n" + comments.map((c) => c.replace(/^--\s?/, "")).join("\n"));
    console.log("> " + sql.replace(/\s+/g, " "));
    await client.query("SAVEPOINT step");
    try {
      const result = await client.query(sql);
      if (result.rows.length > 0) console.table(result.rows);
      else console.log(`${result.command}: ${result.rowCount ?? 0} row(s)`);
      await client.query("RELEASE SAVEPOINT step");
    } catch (error) {
      console.log(`ERROR: ${error.message}`);
      await client.query("ROLLBACK TO SAVEPOINT step");
    }
  }
} finally {
  // Always undo: demos only look, they never keep a change.
  await client.query("ROLLBACK").catch(() => {});
  await client.end();
}
