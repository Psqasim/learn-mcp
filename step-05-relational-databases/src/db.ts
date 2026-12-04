import { env } from "cloudflare:workers";
import { Client } from "pg";

// Business data lives in Neon Postgres; sign-in data stays in D1.
//
// One Client per use, never shared between requests: connect, run the fixed
// queries, close. A Worker keeps no connection in memory between requests
// (book lesson 17.4), and Step 06 puts Hyperdrive's pool in front of this.
export async function withDb<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.DATABASE_URL });

  // pg emits "error" when an idle connection drops. Without a listener that
  // becomes an unhandled error that crashes the request; with one it is
  // logged (the message only, never the connection string).
  client.on("error", (error) => console.error("Postgres connection error:", error.message));

  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}
