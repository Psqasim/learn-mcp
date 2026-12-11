import { getMcpAuthContext } from "agents/mcp/server";
import type { JWTPayload } from "jose";

// The tenant module: the one place that decides who is calling and for which
// company. It runs once per /mcp request (index.ts), never from tool input.
//
// - userId comes from the verified token's `sub`.
// - orgId (the company) comes from the verified token's company claim, which
//   Better Auth set when the user connected. A token speaks for one company.
// - role and tier are read from D1 on every request, so a removed member is
//   refused, a demoted admin loses admin tools, and a company moved to its own
//   database is routed there, on the very next call.
// - requestId is new for every request, so logs and (in later steps)
//   background work can be traced back to the call that started them.
export type Role = "admin" | "member";

// shared: the pooled database, kept apart by row-level security.
// enterprise: the company's own dedicated database (see TENANCY.md).
export type Tier = "shared" | "enterprise";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: Role;
  tier: Tier;
  requestId: string;
}

// What every queue message, Workflow run, task and event will carry from
// Step 12 on. The handler re-checks membership before it touches data, so
// the role and tier are left out on purpose: they may have changed by then.
export type TenantEnvelope = Pick<TenantContext, "orgId" | "userId" | "requestId">;

export async function resolveTenant(
  db: D1Database,
  claims: JWTPayload,
  orgClaim: string,
  requestId: string = crypto.randomUUID(),
): Promise<TenantContext | null> {
  const userId = claims.sub;
  const orgId = claims[orgClaim];
  if (typeof userId !== "string" || userId === "" || typeof orgId !== "string" || orgId === "") {
    return null;
  }

  // One query: the membership (role) and the company's tier. No member row
  // means not a member (removed, or a forged claim). No tenant row means the
  // company is on the shared tier, the default for every new company.
  const row = await db
    .prepare(
      `SELECT m.role AS role, t.tier AS tier
         FROM member m LEFT JOIN tenant t ON t.org_id = m.organizationId
        WHERE m.userId = ? AND m.organizationId = ?`,
    )
    .bind(userId, orgId)
    .first<{ role: string; tier: string | null }>();
  if (!row) return null;

  // Better Auth's organization roles are owner, admin and member. Our server
  // only knows two levels, so an owner counts as an admin.
  const role: Role = row.role === "admin" || row.role === "owner" ? "admin" : "member";
  const tier: Tier = row.tier === "enterprise" ? "enterprise" : "shared";
  return { orgId, userId, role, tier, requestId };
}

// A company's tier on its own, for background work that must record something
// even when the person who started it has been removed.
export async function companyTier(db: D1Database, orgId: string): Promise<Tier> {
  const row = await db.prepare("SELECT tier FROM tenant WHERE org_id = ?").bind(orgId).first<{ tier: string }>();
  return row?.tier === "enterprise" ? "enterprise" : "shared";
}

// A KV key, cache key or log label that belongs to the caller's company:
// org:<orgId>:<part>:<part>... Every company-owned name is built here, so a
// key can never be written without its company in front.
export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  if (parts.length === 0 || parts.some((part) => part === "")) {
    throw new Error("tenantKey needs at least one non-empty part");
  }
  return ["org", ctx.orgId, ...parts].join(":");
}

// The name of a per-user Durable Object (Step 11 on): one object per user per
// company, named from the verified ids, never from tool input.
export function tenantObjectName(ctx: TenantContext): string {
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}

// The name of the one object that counts a company's usage (step 20).
export function companyObjectName(orgId: string): string {
  if (!orgId) throw new Error("companyObjectName needs a company id");
  return `org:${orgId}`;
}

// The envelope background work will carry (Step 12 on).
export function tenantEnvelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

// Hands the tenant context to the agents MCP handler for one request. The
// handler exposes ctx.props to the server factory as the request's auth
// context (see tenantFromContext below). It is a plain object with only the
// fields the handler reads, so nothing else from the real ctx leaks in.
export function withTenant(
  ctx: ExecutionContext,
  tenant: TenantContext,
  token?: { scopes: string[]; clientId: string; audience: string },
): ExecutionContext {
  return {
    waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
    passThroughOnException: () => ctx.passThroughOnException(),
    props: { ...tenant },
    // What the SDK's scope checks read. The access token itself is left out on
    // purpose: nothing past this point can pass it on to another service.
    ...(token && {
      auth: { token: "verified", clientId: token.clientId, scope: token.scopes, audience: token.audience },
    }),
  } as unknown as ExecutionContext; // a narrower object than the full type, on purpose
}

// Inside the MCP handler, the tenant context travels in the request's auth
// context (set from ctx.props in index.ts). Refuse to build a server without
// a complete one, so a wiring mistake fails loudly instead of serving data
// with no owner.
export function tenantFromContext(): TenantContext {
  const props = getMcpAuthContext()?.props;
  const { orgId, userId, role, tier, requestId } = (props ?? {}) as Partial<TenantContext>;
  if (
    typeof orgId !== "string" ||
    orgId === "" ||
    typeof userId !== "string" ||
    userId === "" ||
    (role !== "admin" && role !== "member") ||
    (tier !== "shared" && tier !== "enterprise") ||
    typeof requestId !== "string" ||
    requestId === ""
  ) {
    throw new Error("No verified tenant context for this request.");
  }
  return { orgId, userId, role, tier, requestId };
}
