import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { auth, MCP_RESOURCE, ORG_CLAIM } from "./auth";
import { companyChoices } from "./company-picker";
import { consumeEvents, sweepEvents } from "./event-delivery";
import { consumeImports } from "./import-consumer";
import { consentDetails } from "./consent";
import { invitationView } from "./invitations";
import { consentPage, invitePage, selectCompanyPage, signInPage } from "./pages";
import { createServer } from "./server";
import { resolveTenant, tenantFromContext, withTenant } from "./tenant";

// A Durable Object class must be exported by the Worker's main module.
export { UserState } from "./user-state";
// So must a Workflow class (step 13).
export { SalesReportWorkflow } from "./report-workflow";

// Created once, when the Worker starts. The handler keeps no request data:
// for every request it builds a fresh McpServer for the caller's tenant
// context, so any copy of the Worker can answer any request.
const handler = createMcpHandler(() => createServer(tenantFromContext()), { route: "/mcp" });

// Discovery metadata that clients fetch from the root of the site.
const authServerMetadata = oauthProviderAuthServerMetadata(auth);
const openIdConfiguration = oauthProviderOpenIdConfigMetadata(auth);

// /invite/<id>, where the id is the UUID invite_member made. Anything else
// under /invite falls through to 404 without touching D1.
const INVITE_PATH = /^\/invite\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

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

    // 3. The pages the OAuth flow sends people to, and the invitation page.
    if (request.method === "GET" && pathname === "/sign-in") return signInPage();
    if (request.method === "GET" && pathname === "/select-company") {
      return selectCompanyPage(await companyChoices(request));
    }
    if (request.method === "GET" && pathname === "/consent") return consentPage(await consentDetails(request));
    const invite = INVITE_PATH.exec(pathname);
    if (request.method === "GET" && invite?.[1]) {
      return invitePage(await invitationView(request, invite[1]), invite[1]);
    }

    // 4. The MCP server, behind a valid token. requireMcpAuth checks the
    //    signature, issuer, audience (our /mcp) and expiry, and answers a
    //    missing or bad token with 401 + WWW-Authenticate, which starts sign-in.
    if (pathname === "/mcp") {
      const protectedMcp = requireMcpAuth(
        auth,
        async (req, claims) => {
          // The tenant module: company from the token, membership, role and
          // tier from D1, checked again on every request.
          const tenant = await resolveTenant(env.DB, claims, ORG_CLAIM);
          if (!tenant) {
            return jsonRpcError(403, "You are no longer a member of this company. Reconnect to sign in again.");
          }
          return handler(req, env, withTenant(ctx, tenant));
        },
        { resource: MCP_RESOURCE },
      );
      return protectedMcp(request);
    }

    return new Response("Not found", { status: 404 });
  },

  // Messages from the events queue (step 15), and from the import queue and
  // its dead-letter queue (step 12).
  async queue(batch, env) {
    if (batch.queue.endsWith("-events")) await consumeEvents(batch, env);
    else await consumeImports(batch, env);
  },

  // Hourly: publishes any event still waiting in an outbox (step 15).
  async scheduled(_controller, env) {
    await sweepEvents(env);
  },
} satisfies ExportedHandler<Env>;
