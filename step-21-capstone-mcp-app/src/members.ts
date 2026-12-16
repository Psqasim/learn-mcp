import type { TenantContext } from "./tenant";

// Companies and their members, in D1 (Better Auth's organization tables).
// Every query is scoped by the tenant context: the caller's own user id for
// "my companies", the caller's own company for invitations and removals.
// No function here takes a company id from tool input.

// Thrown for a request we refuse on purpose; the tool shows the message.
export class MemberRequestRejected extends Error {}

export interface MyCompany {
  name: string;
  role: string;
  current: boolean;
}

export async function listMyCompanies(db: D1Database, tenant: TenantContext): Promise<MyCompany[]> {
  const { results } = await db
    .prepare(
      `SELECT o.id AS id, o.name AS name, m.role AS role
         FROM member m JOIN organization o ON o.id = m.organizationId
        WHERE m.userId = ?
        ORDER BY o.name, o.createdAt`,
    )
    .bind(tenant.userId)
    .all<{ id: string; name: string; role: string }>();
  // The company ids stay on the server: the model can't use one anyway.
  return results.map((r) => ({ name: r.name, role: r.role, current: r.id === tenant.orgId }));
}

// Invitations last a week, like Better Auth's own default.
const INVITATION_DAYS = 7;

export interface CreatedInvitation {
  invitationId: string;
  role: "admin" | "member";
  expiresAt: string;
}

export async function inviteMember(
  db: D1Database,
  tenant: TenantContext,
  email: string,
  role: "admin" | "member",
): Promise<CreatedInvitation> {
  const address = email.trim().toLowerCase();

  const already = await db
    .prepare(
      `SELECT 1 FROM member m JOIN "user" u ON u.id = m.userId
        WHERE m.organizationId = ? AND lower(u.email) = ?`,
    )
    .bind(tenant.orgId, address)
    .first();
  if (already) throw new MemberRequestRejected("That person is already a member of your company.");

  const now = new Date();
  const invitationId = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + INVITATION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  // The "no open invitation yet" check and the insert are ONE statement, so
  // two admins inviting the same address at the same moment can't both pass
  // a separate check and then both insert: SQLite runs a single statement
  // atomically, so the second one sees the first one's row and adds nothing.
  const inserted = await db
    .prepare(
      `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId)
       SELECT ?, ?, ?, ?, 'pending', ?, ?, ?
        WHERE NOT EXISTS (
          SELECT 1 FROM invitation
           WHERE organizationId = ? AND lower(email) = ? AND status = 'pending' AND expiresAt > ?)`,
    )
    .bind(
      invitationId,
      tenant.orgId,
      address,
      role,
      expiresAt,
      now.toISOString(),
      tenant.userId,
      tenant.orgId,
      address,
      now.toISOString(),
    )
    .run();
  if (inserted.meta.changes === 0) {
    throw new MemberRequestRejected(
      "There is already an open invitation for that address. Pass on the link you got then, or wait until it expires.",
    );
  }
  return { invitationId, role, expiresAt };
}

export interface RemovedMember {
  name: string;
  role: string;
}

// userRef is the short id list_company_members shows (the first 8
// characters of a user id), so the model never needs an email to remove
// someone.
export async function findMember(db: D1Database, tenant: TenantContext, userRef: string) {
  const { results } = await db
    .prepare(
      `SELECT m.id AS memberId, m.userId AS userId, m.role AS role, u.name AS name
         FROM member m JOIN "user" u ON u.id = m.userId
        WHERE m.organizationId = ?`,
    )
    .bind(tenant.orgId)
    .all<{ memberId: string; userId: string; role: string; name: string }>();

  const [target, ...others] = results.filter((m) => m.userId.startsWith(userRef));
  if (!target) {
    throw new MemberRequestRejected(
      "No member of your company has that reference. Call list_company_members and use the userRef it shows.",
    );
  }
  if (others.length > 0) {
    throw new MemberRequestRejected("More than one member matches that reference. Use more characters of it.");
  }

  // Only admins get here, so refusing self-removal also means a company can
  // never lose its last admin through this tool.
  if (target.userId === tenant.userId) {
    throw new MemberRequestRejected("You can't remove yourself. Ask another admin of your company to do it.");
  }

  return target;
}

export async function removeMember(db: D1Database, tenant: TenantContext, userRef: string): Promise<RemovedMember> {
  const target = await findMember(db, tenant, userRef);
  // Scoped by the company as well as the row id, so even a wrong id could
  // never remove a membership in another company.
  await db.prepare("DELETE FROM member WHERE id = ? AND organizationId = ?").bind(target.memberId, tenant.orgId).run();
  return { name: target.name, role: target.role };
}
