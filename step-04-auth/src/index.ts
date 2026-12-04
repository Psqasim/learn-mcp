import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { auth, MCP_RESOURCE, ORG_CLAIM } from "./auth";
import { consentDetails } from "./consent";
import { identityFromContext, resolveIdentity, withIdentity } from "./identity";
import { consentPage, signInPage } from "./pages";
import { createServer } from "./server";

// Created once, when the Worker starts. The handler keeps no request data:
// for every request it builds a fresh McpServer for the caller's identity,
// so any copy of the Worker can answer any request.
//
// After a note is created or deleted, the server rings handler.notify, which
// sends notifications/resources/list_changed to clients with an open
// subscriptions/listen stream on THIS copy of the Worker only. The message
// carries no data: clients re-read their own list, which is scoped to them.
const handler = createMcpHandler(
  () => createServer(identityFromContext(), () => handler.notify.resourcesChanged()),
  { route: "/mcp" },
);

// Discovery metadata that clients fetch from the root of the site.
const authServerMetadata = oauthProviderAuthServerMetadata(auth);
const openIdConfiguration = oauthProviderOpenIdConfigMetadata(auth);

function jsonRpcError(status: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status });
}

// Wrap the handler in an object instead of exporting it directly:
// Wrangler treats a function default export as a WorkerEntrypoint class.
export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);

    // 1. Better Auth: sign-in, Google callback, OAuth authorize/token/register,
    //    consent and JWKS.
    if (pathname.startsWith("/api/auth/")) return auth.handler(request);

    // 2. Discovery: where to sign in, and what this resource is.
    if (pathname.startsWith("/.well-known/oauth-protected-resource")) return auth.handler(request);
    if (pathname.startsWith("/.well-known/oauth-authorization-server")) return authServerMetadata(request);
    if (pathname.startsWith("/.well-known/openid-configuration")) return openIdConfiguration(request);

    // 3. The two pages the OAuth flow sends people to.
    if (request.method === "GET" && pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && pathname === "/consent") return consentPage(await consentDetails(request));

    // 4. The MCP server, behind a valid token. requireMcpAuth checks the
    //    signature, issuer, audience (our /mcp) and expiry, and answers a
    //    missing or bad token with 401 + WWW-Authenticate, which starts sign-in.
    if (pathname === "/mcp") {
      const protectedMcp = requireMcpAuth(
        auth,
        async (req, claims) => {
          const identity = await resolveIdentity(env.DB, claims, ORG_CLAIM);
          if (!identity) {
            return jsonRpcError(403, "You are no longer a member of this company. Reconnect to sign in again.");
          }
          return handler(req, env, withIdentity(ctx, identity));
        },
        { resource: MCP_RESOURCE },
      );
      return protectedMcp(request);
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
