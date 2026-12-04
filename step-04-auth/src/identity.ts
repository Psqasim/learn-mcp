import { getMcpAuthContext } from "agents/mcp/server";
import type { JWTPayload } from "jose";

// Who is calling: resolved once per /mcp request, never from tool input.
// - userId comes from the verified token's `sub`.
// - orgId (the company) comes from the verified token's company claim, which
//   Better Auth set when the user connected.
// - role is looked up in D1 on every request, so a removed or demoted user
//   loses their rights on the next call, not when their token expires.
export type Role = "admin" | "member";

export interface Identity {
  userId: string;
  orgId: string;
  role: Role;
}

export async function resolveIdentity(
  db: D1Database,
  claims: JWTPayload,
  orgClaim: string,
): Promise<Identity | null> {
  const userId = claims.sub;
  const orgId = claims[orgClaim];
  if (typeof userId !== "string" || userId === "" || typeof orgId !== "string" || orgId === "") {
    return null;
  }

  const row = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;

  // Better Auth's organization roles are owner, admin and member. Our server
  // only knows two levels, so an owner counts as an admin.
  const role: Role = row.role === "admin" || row.role === "owner" ? "admin" : "member";
  return { userId, orgId, role };
}

// The one place that builds a storage prefix from an identity. Every KV key
// for a note starts with it, so a user can only ever list, read or delete keys
// under their own company and user. Better Auth ids never contain ":", and
// the check makes sure no id can step into another prefix.
export function tenantPrefix(identity: Identity): string {
  if (identity.orgId.includes(":") || identity.userId.includes(":")) {
    throw new Error("Invalid identity for a storage key.");
  }
  return `org:${identity.orgId}:user:${identity.userId}:`;
}

// Hands the verified identity to the agents MCP handler for one request. The
// handler exposes ctx.props to the server factory as the request's auth
// context (see identityFromContext below). It is a plain object with only
// the fields the handler reads, so nothing else from the real ctx leaks in.
export function withIdentity(ctx: ExecutionContext, identity: Identity): ExecutionContext {
  return {
    waitUntil: (promise: Promise<unknown>) => ctx.waitUntil(promise),
    passThroughOnException: () => ctx.passThroughOnException(),
    props: { ...identity },
  } as unknown as ExecutionContext; // a narrower object than the full type, on purpose
}

// Inside the MCP handler, the identity travels in the request's auth context
// (set from ctx.props in index.ts). Refuse to build a server without one, so a
// wiring mistake fails loudly instead of serving data with no owner.
export function identityFromContext(): Identity {
  const props = getMcpAuthContext()?.props;
  const { userId, orgId, role } = (props ?? {}) as Partial<Identity>;
  if (typeof userId !== "string" || typeof orgId !== "string" || (role !== "admin" && role !== "member")) {
    throw new Error("No verified identity for this request.");
  }
  return { userId, orgId, role };
}
