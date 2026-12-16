import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { env } from "cloudflare:workers";
import { auth } from "./auth";

// The company picker (/select-company): shown during sign-in to someone who
// belongs to more than one company, so they choose which company the new
// token speaks for. One token, one company (TENANCY.md). When the picker is
// shown is decided by needsCompanyPick (src/company-pick.ts).

export interface CompanyChoice {
  id: string;
  name: string;
  role: string;
}

// The companies to offer: only the signed-in user's own, and only when the
// page was reached through Better Auth's signed redirect (the same check as
// the consent page), so a made-up link shows nothing.
export async function companyChoices(request: Request): Promise<CompanyChoice[] | null> {
  const params = new URL(request.url).searchParams;
  const signedNames = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const query = new URLSearchParams([...params].filter(([name]) => signedNames.has(name))).toString();
  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(query, secret))) return null;

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return null;

  const { results } = await env.DB.prepare(
    `SELECT o.id AS id, o.name AS name, m.role AS role
       FROM member m JOIN organization o ON o.id = m.organizationId
      WHERE m.userId = ?
      ORDER BY o.name, o.createdAt`,
  )
    .bind(session.user.id)
    .all<CompanyChoice>();
  return results;
}
