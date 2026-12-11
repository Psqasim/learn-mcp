import { env } from "cloudflare:workers";
import { errorClass, inSpan } from "./observe";
import { Client } from "pg";
import type { TenantContext, Tier } from "./tenant";

// Business data lives in Neon Postgres; sign-in data stays in D1.
//
// The Worker reaches Neon only through Hyperdrive, as the connector role
// stockroom_app (no BYPASSRLS, no schema changes). Hyperdrive keeps a pool of
// warm connections near the database, so a new Client per call is cheap: it
// borrows a pooled connection instead of opening a new one to Neon. The
// Worker holds no connection string of its own: the bindings provide them.

// The tenant router: which database a tier lives in. This is the only place
// that knows there is more than one database (TENANCY.md, "Decision").
//   shared      → HYPERDRIVE, the pooled database, row-level security per row
//   enterprise  → HYPERDRIVE_ENTERPRISE, the enterprise company's own database
// The switch has no default, so adding a tier without a database here is a
// type error, not a company silently sent to the shared database.
function databaseFor(tier: Tier): Hyperdrive {
  switch (tier) {
    case "shared":
      return env.HYPERDRIVE;
    case "enterprise":
      return env.HYPERDRIVE_ENTERPRISE;
    default: {
      const unknownTier: never = tier;
      throw new Error(`No database for tier ${String(unknownTier)}`);
    }
  }
}

// Tools never call withDb directly: they use forTenant, below. withDb on its
// own sets no company, so under row-level security it sees no business rows.
export async function withDb<T>(tier: Tier, work: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: databaseFor(tier).connectionString });

  // pg emits "error" when an idle connection drops. Without a listener that
  // becomes an unhandled error that crashes the request; with one it is
  // logged (the message only, never the connection string or any row).
  client.on("error", (error) => console.error("Postgres connection error:", errorClass(error)));

  await client.connect();
  try {
    return await work(client);
  } finally {
    // Closing hands the connection back to Hyperdrive's pool.
    await client.end().catch(() => {});
  }
}

// The part of the tenant context the router needs: the company and its tier.
export type TenantScope = Pick<TenantContext, "orgId" | "tier">;

// The one way tools reach business data (book lesson 19.9).
//
// It picks the company's database by tier, so a tool passes the tenant
// context and never learns which database answered. Then it opens a
// transaction, sets the company for that transaction only, runs
// the tool's queries and commits. If anything throws, ROLLBACK undoes every
// statement already run, so a half-written order never stays behind.
//
// The company is passed as a parameter ($1), never pasted into the SQL, and
// it always comes from the verified token (tenant.orgId), never from tool
// input. set_config(..., true) is SET LOCAL: when the transaction ends the
// setting is gone, so the pooled connection Hyperdrive hands to the next
// request carries no company at all, and row-level security fails closed.
//
// The dedicated database gets the same transaction and the same setting:
// row-level security is in force there too, so a company sent to the wrong
// database by mistake would still see none of the rows in it.
export async function forTenant<T>(tenant: TenantScope, work: (db: Client) => Promise<T>): Promise<T> {
  const { orgId, tier } = tenant;
  if (!orgId) throw new Error("forTenant needs a company id");
  return inSpan("db.transaction", { "db.tier": tier, "tenant.org": orgId }, () => withDb(tier, async (db) => {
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
  }));
}

// A Stripe webhook arrives with no signed-in user, so no company can be set
// and row-level security hides every row. Two database functions answer one
// question each (migration 0019): which company is this session, or this
// subscription, recorded against? The record lives in the company's own
// database, so both are asked.
const BILLING_LOOKUPS = {
  session: "SELECT billing.company_for_session($1) AS org_id",
  subscription: "SELECT billing.company_for_subscription($1) AS org_id",
};

export async function billingCompany(kind: keyof typeof BILLING_LOOKUPS, id: string): Promise<TenantScope | null> {
  if (!id) return null;
  for (const tier of ["shared", "enterprise"] as const) {
    const orgId = await withDb(tier, async (db) =>
      (await db.query<{ org_id: string | null }>(BILLING_LOOKUPS[kind], [id])).rows[0]?.org_id,
    );
    if (orgId) return { orgId, tier };
  }
  return null;
}
