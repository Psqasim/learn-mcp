import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { env } from "cloudflare:workers";
import { auth } from "./auth";

// What the consent page shows, so a person can see WHO they are allowing and
// WHERE the token will go, instead of a meaningless client id. An attacker's
// look-alike app would show its own name and its own host here.
export interface ConsentDetails {
  appName: string;
  redirectHost: string;
  scope: string;
  // The display name of the account that is signed in (never the email), so
  // a leftover session for the wrong account is easy to spot.
  signedInAs: string;
}

// Better Auth sends people to /consent with a signed query (sig, plus a
// ba_param list of the signed names). Only those signed values are trusted:
// if the signature doesn't check out, the link was changed or made up, and
// the page shows no Allow button at all.
export async function consentDetails(request: Request): Promise<ConsentDetails | null> {
  const params = new URL(request.url).searchParams;
  const signedNames = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const query = new URLSearchParams([...params].filter(([name]) => signedNames.has(name))).toString();
  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(query, secret))) return null;

  const signed = new URLSearchParams(query);
  const clientId = signed.get("client_id");
  if (!clientId) return null;

  const client = await env.DB.prepare('SELECT name, redirectUris FROM "oauthClient" WHERE clientId = ?')
    .bind(clientId)
    .first<{ name: string | null; redirectUris: string }>();
  if (!client) return null;

  const session = await auth.api.getSession({ headers: request.headers });

  return {
    appName: client.name?.trim() || "An unnamed app",
    redirectHost: firstRedirectHost(signed.get("redirect_uri") ?? client.redirectUris),
    scope: signed.get("scope") ?? "",
    signedInAs: session?.user.name?.trim() || "an account with no name",
  };
}

// Better Auth stores redirect URIs as text; accept a JSON array, a
// comma-separated list or a single URI, and show only the host.
function firstRedirectHost(stored: string): string {
  let first = stored;
  try {
    const parsed: unknown = JSON.parse(stored);
    if (Array.isArray(parsed) && typeof parsed[0] === "string") first = parsed[0];
  } catch {
    first = stored.split(",")[0]?.trim() ?? stored;
  }
  try {
    return new URL(first).host;
  } catch {
    return "an unknown address";
  }
}
