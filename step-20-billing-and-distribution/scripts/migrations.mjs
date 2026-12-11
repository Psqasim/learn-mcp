// Applies the numbered SQL files in db/migrations/ to a Postgres database,
// once each and in order, and records which ones ran.
//
// Used by scripts/migrate.mjs (npm run migrate) and by the test setup.
// It never prints the connection string.
import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

const MIGRATIONS_DIR = new URL("../db/migrations/", import.meta.url);
const FILE_NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

// Only the schemas our migrations create. A reset drops exactly these, so it
// can never touch anything else in the database.
const OUR_SCHEMAS = ["sales", "staging", "billing"];

// No db/migrations/ folder yet simply means no migrations yet.
async function listFiles() {
  try {
    return await readdir(MIGRATIONS_DIR);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export async function applyMigrations(connectionString, { reset = false, log = console.log } = {}) {
  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error("Postgres connection error:", error.message));
  await client.connect();

  try {
    if (reset) {
      for (const schema of OUR_SCHEMAS) await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await client.query("DROP TABLE IF EXISTS public.schema_migrations");
      log("Reset: dropped our schemas and the migration record.");
    }

    // The checklist of migrations that already ran.
    await client.query(
      `CREATE TABLE IF NOT EXISTS public.schema_migrations (
         name text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );

    const files = (await listFiles()).filter((name) => FILE_NAME.test(name)).sort();
    const { rows } = await client.query("SELECT name FROM public.schema_migrations");
    const done = new Set(rows.map((row) => row.name));
    const todo = files.filter((name) => !done.has(name));

    if (todo.length === 0) {
      log(`Nothing to do: all ${files.length} migration(s) already ran.`);
      return [];
    }

    for (const name of todo) {
      const sql = await readFile(new URL(name, MIGRATIONS_DIR), "utf8");
      // Each file runs in its own transaction: it applies completely, or not at all.
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
        log(`Applied ${name}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${name} failed and was rolled back: ${error.message}`);
      }
    }
    return todo;
  } finally {
    await client.end();
  }
}
