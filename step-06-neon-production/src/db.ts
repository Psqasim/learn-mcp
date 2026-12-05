import { env } from "cloudflare:workers";
import { Client } from "pg";

// Business data lives in Neon Postgres; sign-in data stays in D1.
//
// The Worker reaches Neon only through Hyperdrive, as the connector role
// stockroom_app (no BYPASSRLS, no schema changes). Hyperdrive keeps a pool of
// warm connections near the database, so a new Client per call is cheap: it
// borrows a pooled connection instead of opening a new one to Neon. The
// Worker holds no connection string of its own: the binding provides it.
//
// Tools never call withDb directly: they use forTenant, below. withDb on its
// own sets no company, so under row-level security it sees no business rows.
export async function withDb<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });

  // pg emits "error" when an idle connection drops. Without a listener that
  // becomes an unhandled error that crashes the request; with one it is
  // logged (the message only, never the connection string or any row).
  client.on("error", (error) => console.error("Postgres connection error:", error.message));

  await client.connect();
  try {
    return await work(client);
  } finally {
    // Closing hands the connection back to Hyperdrive's pool.
    await client.end().catch(() => {});
  }
}

// The one way tools reach business data (book lesson 19.9).
//
// It opens a transaction, sets the company for that transaction only, runs
// the tool's queries and commits. If anything throws, ROLLBACK undoes every
// statement already run, so a half-written order never stays behind.
//
// The company is passed as a parameter ($1), never pasted into the SQL, and
// it always comes from the verified token (identity.orgId), never from tool
// input. set_config(..., true) is SET LOCAL: when the transaction ends the
// setting is gone, so the pooled connection Hyperdrive hands to the next
// request carries no company at all, and row-level security fails closed.
export async function forTenant<T>(orgId: string, work: (db: Client) => Promise<T>): Promise<T> {
  if (!orgId) throw new Error("forTenant needs a company id");
  return withDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await work(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}
