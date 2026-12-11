import { cimd, createCimdClientDiscovery, type CimdOptions } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { extendOAuthProvider, type ClientDiscovery } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { env } from "cloudflare:workers";
import { fetchClientMetadataResource, isAllowedClientIdUrl } from "./cimd-fetch";
import { needsCompanyPick } from "./company-pick";
import { isAllowedRedirectUri } from "./client-policy";
import { READ_SCOPE, WRITE_SCOPE } from "./scopes";

// Better Auth is our OAuth server: it signs users in (with Google), keeps
// users, sessions, clients and companies in D1, and issues the access tokens
// that Claude and ChatGPT send to /mcp. It holds no request data in memory,
// so one instance per Worker copy is safe.

// The public address of this Worker. Set in cloudflare.config.ts, and overridden in
// .dev.vars for local work (http://localhost:8787).
const BASE_URL = env.BETTER_AUTH_URL;

// The MCP endpoint every access token is bound to (its audience).
export const MCP_RESOURCE = `${BASE_URL}/mcp`;

// The claim in the access token that carries the user's company. Namespaced
// with our own URL, as OAuth asks for custom claims.
export const ORG_CLAIM = `${BASE_URL}/org`;

export const auth = betterAuth({
  baseURL: BASE_URL,
  secret: env.BETTER_AUTH_SECRET,
  // D1 binding, detected by Better Auth. D1 holds auth data only; notes stay in KV.
  database: env.DB,
  trustedOrigins: [BASE_URL],

  // Sign-in is Google only: we never see or store a password.
  // prompt "select_account" lets you choose which of your Google accounts to use.
  socialProviders: {
    google: {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      prompt: "select_account",
    },
  },

  databaseHooks: {
    user: {
      create: {
        // Every user needs a company (tenant). The first sign-in creates a
        // personal one, named without the email so no address leaks into data
        // or screenshots.
        after: async (user) => createPersonalWorkspace(user.id),
      },
    },
    session: {
      create: {
        // Start each session in the user's company, so the OAuth consent
        // (and the token) is tied to it.
        before: async (session) => ({
          data: { ...session, activeOrganizationId: await firstCompanyId(session.userId) },
        }),
      },
    },
  },

  plugins: [
    // Companies, members and roles. The creator of a company is its admin;
    // people added later are members.
    organization({ creatorRole: "admin" }),

    // Signs access tokens as JWTs, with keys kept in D1, so /mcp can verify
    // them without a network call.
    jwt(),

    // The OAuth provider configured for MCP: binds tokens to MCP_RESOURCE and
    // serves the discovery metadata clients read after a 401.
    mcp({
      resource: MCP_RESOURCE,
      // What a client can ask for: the usual sign-in scopes and our two.
      scopes: ["openid", "profile", "email", "offline_access", READ_SCOPE, WRITE_SCOPE],
      loginPage: "/sign-in",
      consentPage: "/consent",

      // Dynamic Client Registration: the fallback the 2026-07-28 spec still
      // allows for clients that don't use CIMD yet. Open registration is
      // needed because the AI app registers before anyone has signed in.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,

      // Because registration is open, also check where the token would go:
      // the redirect must match the client's registered one (Better Auth's
      // default check) AND point at Claude, ChatGPT or localhost.
      validateRedirectUri: (redirectUri, _registeredUris, defaultResult) =>
        defaultResult && isAllowedRedirectUri(redirectUri),

      // Record consent per company, so the token knows which company it is for.
      postLogin: {
        // Someone in more than one company picks one here before consent;
        // see needsCompanyPick for exactly when.
        page: "/select-company",
        shouldRedirect: async ({ session, isContinuation }) =>
          needsCompanyPick(
            await companyIdsOf(session.userId),
            session.activeOrganizationId as string | null | undefined,
            isContinuation,
          ),
        consentReferenceId: ({ session }) => {
          const orgId = session.activeOrganizationId;
          if (typeof orgId !== "string" || orgId === "") {
            throw new Error("This account has no company yet. Sign in again.");
          }
          return orgId;
        },
      },

      // Put the company in the access token, and refuse a token if the user
      // is no longer a member of it.
      customAccessTokenClaims: async ({ user, referenceId }) => {
        if (!user || !referenceId || !(await isMember(user.id, referenceId))) {
          throw new Error("The user is not a member of this company.");
        }
        return { [ORG_CLAIM]: referenceId };
      },
    }),

    // Client ID Metadata Documents: the registration the spec prefers.
    cimdWithoutSharedState({
      fetchClientMetadataResource,
      metadataProfile: "mcp-2026-07-28",
      isMetadataDocumentUrlAllowed: (clientIdUrl) => isAllowedClientIdUrl(clientIdUrl),
    }),
  ],
});

// The stock cimd() plugin keeps a cache and a list of "fetches in progress"
// in memory, shared by every request. On Workers that breaks: a request that
// arrives while another request's fetch is still running joins that fetch's
// promise, and a promise created by one request can't be settled by another
// ("This promise was created by a request that has since ended"), so sign-in
// returned HTTP 500. ChatGPT sends several authorize requests a second apart,
// so it hit this at once. Fix: build a fresh resolver for every call, so no
// promise or cache is ever shared between requests. The price is one small
// fetch of the client's metadata document per sign-in (the allowlist, the
// 5-second timeout and the 64 KB limit still apply).
function cimdWithoutSharedState(options: CimdOptions): ReturnType<typeof cimd> {
  const discovery: ClientDiscovery = {
    ...createCimdClientDiscovery(options),
    resolve: (ctx, clientId, existingClient) =>
      createCimdClientDiscovery(options).resolve(ctx, clientId, existingClient),
  };
  return {
    id: "cimd",
    version: cimd(options).version,
    init(ctx) {
      extendOAuthProvider(ctx, { clientDiscovery: discovery });
    },
  };
}

// The explicit Promise<void> return type keeps TypeScript from tying this
// function's type to `auth`, which it uses.
async function createPersonalWorkspace(userId: string): Promise<void> {
  await auth.api.createOrganization({
    body: { name: "Personal workspace", slug: `personal-${userId}`, userId },
  });
}

async function firstCompanyId(userId: string): Promise<string | null> {
  const row = await env.DB.prepare(
    "SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt LIMIT 1",
  )
    .bind(userId)
    .first<{ organizationId: string }>();
  return row?.organizationId ?? null;
}

async function companyIdsOf(userId: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT organizationId FROM member WHERE userId = ?")
    .bind(userId)
    .all<{ organizationId: string }>();
  return results.map((r) => r.organizationId);
}

async function isMember(userId: string, orgId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 AS ok FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first();
  return row !== null;
}
