import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { inSpan, logEvent } from "./observe";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { auth, MCP_RESOURCE, ORG_CLAIM } from "./auth";
import { handleStripeWebhook } from "./billing";
import { companyChoices } from "./company-picker";
import { consumeEvents, sweepEvents } from "./event-delivery";
import { consumeImports } from "./import-consumer";
import { consentDetails } from "./consent";
import { invitationView } from "./invitations";
import { consentPage, billingPage, invitePage, selectCompanyPage, signInPage } from "./pages";
import { createServer } from "./server";
import { READ_SCOPE, WRITE_SCOPE } from "./scopes";
import { resolveTenant, tenantFromContext, withTenant } from "./tenant";

// A Durable Object class must be exported by the Worker's main module.
export { UserState } from "./user-state";
export { CompanyUsage } from "./company-usage";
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

// The largest tool input is a CSV or a policy document, far below this.
export const MAX_BODY_BYTES = 512 * 1024;

// Content-Length is only what the sender says, and may be absent, so the bytes
// are counted as they arrive. Returns null for a body over the limit.
async function limitedRequest(request: Request): Promise<Request | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return null;
  if (!request.body) return request;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  return new Request(request, { body: await new Blob(chunks).arrayBuffer() });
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

    // Stripe (step 20): the signed webhook, and the two pages Checkout returns
    // to. Neither page changes anything: only the webhook does.
    if (request.method === "POST" && pathname === "/billing/webhook") return handleStripeWebhook(request);
    if (request.method === "GET" && pathname === "/billing/done") return billingPage(true);
    if (request.method === "GET" && pathname === "/billing/cancelled") return billingPage(false);

    // 4. The MCP server, behind a valid token. requireMcpAuth checks the
    //    signature, issuer, audience (our /mcp) and expiry, and answers a
    //    missing or bad token with 401 + WWW-Authenticate, which starts sign-in.
    if (pathname === "/mcp") {
      const bounded = await limitedRequest(request);
      if (!bounded) return jsonRpcError(413, "The request is too large.");
      // One line per request, including those refused before any tool runs.
      const started = Date.now();
      let caller: { org?: string; user?: string; requestId?: string } = {};
      const protectedMcp = requireMcpAuth(
        auth,
        async (req, claims) => {
          // The tenant module: company from the token, membership, role and
          // tier from D1, checked again on every request.
          const tenant = await resolveTenant(env.DB, claims, ORG_CLAIM);
          if (!tenant) {
            return jsonRpcError(403, "You are no longer a member of this company. Reconnect to sign in again.");
          }
          caller = { org: tenant.orgId, user: tenant.userId, requestId: tenant.requestId };
          // A ceiling per person on all calls, reads included. Writes have
          // their own, tighter limit in UserState.
          const { success } = await env.REQUEST_LIMIT.limit({ key: `org:${tenant.orgId}:user:${tenant.userId}` });
          if (!success) return jsonRpcError(429, "Too many requests. Wait a minute and try again.");
          const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
          const clientId = typeof claims.azp === "string" && claims.azp ? claims.azp : "unknown";
          return handler(req, env, withTenant(ctx, tenant, { scopes, clientId, audience: MCP_RESOURCE }));
        },
        // A token without the read scope gets 403; the challenge asks for both.
        {
          resource: MCP_RESOURCE,
          requiredScopes: [READ_SCOPE],
          challengeScopes: ["offline_access", READ_SCOPE, WRITE_SCOPE],
        },
      );
      const response = await protectedMcp(bounded);
      logEvent("mcp_request", {
        method: bounded.headers.get("mcp-method")?.slice(0, 60),
        // The tool or resource asked for. The sender chose it, so it is cut short.
        name: bounded.headers.get("mcp-name")?.slice(0, 100),
        status: response.status,
        durationMs: Date.now() - started,
        ...caller,
      });
      return response;
    }

    return new Response("Not found", { status: 404 });
  },

  // Messages from the events queue (step 15), and from the import queue and
  // its dead-letter queue (step 12).
  async queue(batch, env) {
    const started = Date.now();
    await inSpan(`queue.consume ${batch.queue}`, { messages: batch.messages.length }, async () => {
      if (batch.queue.endsWith("-events")) await consumeEvents(batch, env);
      else await consumeImports(batch, env);
    });
    logEvent("queue_batch", { queue: batch.queue, messages: batch.messages.length, durationMs: Date.now() - started });
  },

  // Hourly: publishes any event still waiting in an outbox (step 15).
  async scheduled(_controller, env) {
    await sweepEvents(env);
  },
} satisfies ExportedHandler<Env>;
