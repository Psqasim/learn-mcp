import { env } from "cloudflare:workers";
import { auth } from "./auth";

// What the invitation page (/invite/<id>) may show. The company's name and
// the role are shown only to the person the invitation is for, so a link
// forwarded to the wrong person reveals nothing about the company.
export type InvitationView =
  | { kind: "sign-in" }
  | { kind: "not-found" }
  | { kind: "expired" }
  | { kind: "used" }
  | { kind: "unverified" }
  | { kind: "wrong-account" }
  | { kind: "already-member"; companyName: string }
  | { kind: "ready"; companyName: string; role: string; signedInAs: string };

export interface InvitationRow {
  organizationId: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: string;
  companyName: string;
}

export interface SignedInUser {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
}

// The decision, kept apart from D1 and the session so it can be tested on
// its own. Better Auth's accept-invitation endpoint checks the address again
// when the person presses Accept; this decides what the page offers.
export function judgeInvitation(
  invitation: InvitationRow | null,
  user: SignedInUser | null,
  isMember: boolean,
  now: Date,
): InvitationView {
  if (!user) return { kind: "sign-in" };
  if (!invitation) return { kind: "not-found" };
  // Google proves the address; an unverified one could be anyone's.
  if (!user.emailVerified) return { kind: "unverified" };
  // Who it's for comes before its state, so the wrong account learns
  // nothing about the invitation, not even whether it is used or expired.
  if (user.email.trim().toLowerCase() !== invitation.email.trim().toLowerCase()) return { kind: "wrong-account" };
  if (invitation.status !== "pending") return { kind: "used" };
  if (new Date(invitation.expiresAt) <= now) return { kind: "expired" };
  if (isMember) return { kind: "already-member", companyName: invitation.companyName };
  return {
    kind: "ready",
    companyName: invitation.companyName,
    role: invitation.role ?? "member",
    signedInAs: user.name.trim() || "an account with no name",
  };
}

export async function invitationView(request: Request, invitationId: string): Promise<InvitationView> {
  const session = await auth.api.getSession({ headers: request.headers });
  const user = session
    ? { id: session.user.id, name: session.user.name, email: session.user.email, emailVerified: session.user.emailVerified }
    : null;
  if (!user) return judgeInvitation(null, null, false, new Date());

  const invitation = await env.DB.prepare(
    `SELECT i.organizationId AS organizationId, i.email AS email, i.role AS role, i.status AS status,
            i.expiresAt AS expiresAt, o.name AS companyName
       FROM invitation i JOIN organization o ON o.id = i.organizationId
      WHERE i.id = ?`,
  )
    .bind(invitationId)
    .first<InvitationRow>();

  const isMember = invitation
    ? (await env.DB.prepare("SELECT 1 FROM member WHERE userId = ? AND organizationId = ?")
        .bind(user.id, invitation.organizationId)
        .first()) !== null
    : false;

  return judgeInvitation(invitation, user, isMember, new Date());
}
