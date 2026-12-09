// A small MCP client for tests, signed in as a chosen tenant context.
//
// In production, index.ts verifies the OAuth token, looks up the role and
// tier in D1 and hands the tenant context to the MCP handler through
// ctx.props. These helpers do that last step directly, through the same
// handler and the same tenantFromContext(), so the tests exercise the real per-request wiring
// without a real Google sign-in. The token check itself is tested separately
// against the deployed routing (see auth.test.ts).
import { createMcpHandler } from "agents/mcp/server";
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createServer } from "../src/server";
import { tenantFromContext, withTenant, type TenantContext } from "../src/tenant";

export const PROTOCOL_VERSION = "2026-07-28";

export type Fetcher = (request: Request) => Promise<Response>;

// A tenant context as resolveTenant would build it: shared tier unless said
// otherwise, and a fixed request id so a failing test is easy to read.
function tenant(orgId: string, userId: string, role: TenantContext["role"]): TenantContext {
  return { orgId, userId, role, tier: "shared", requestId: `test-${userId}` };
}

// Two users in two different companies, plus a member of user A's company.
export const USER_A = tenant("org-a", "user-a", "admin");
export const USER_B = tenant("org-b", "user-b", "admin");
export const MEMBER_OF_A = tenant("org-a", "user-c", "member");
// A company with no sales data (test/global-setup.ts seeds org-a and org-b only).
export const EMPTY_COMPANY = tenant("org-empty", "user-d", "admin");
// A member of a company of its own where create_order tests write, so new
// orders never change the counts other test files check for org-a and org-b.
export const WRITER = tenant("org-writer", "user-w", "member");

const handler = createMcpHandler(() => createServer(tenantFromContext()), { route: "/mcp" });

// The same withTenant() that index.ts uses after verifying a real token.
export function signedInAs(ctx: TenantContext, scopes?: string[]): Fetcher {
  const token = scopes && { scopes, clientId: "test-client", audience: `${env.BETTER_AUTH_URL}/mcp` };
  return (request) => handler(request, env, withTenant(createExecutionContext(), ctx, token));
}

let nextId = 1;

// Send one JSON-RPC request the way a 2026-07-28 client does and return the
// body. `any` because each test reads a different shape out of the result.
//
// The headers repeat what the body says, so the server (and any proxy) can
// route the request without parsing JSON; they must agree with the body.
// There is no handshake since 2026-07-28: every request carries the protocol
// version, the client's identity and its capabilities in _meta.
export async function call(
  fetcher: Fetcher,
  method: string,
  params: Record<string, unknown>,
  clientCapabilities: Record<string, unknown> = {},
): Promise<any> {
  // Mcp-Name carries the tool or prompt name, the resource URI or the task id.
  const name = typeof params.name === "string" ? params.name : (params.uri ?? params.taskId);
  const request = new Request("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      ...(typeof name === "string" ? { "mcp-name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "step-18-tests", version: "0.18.0" },
          "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
        },
      },
    }),
  });
  const response = await fetcher(request);
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const dataLine = text.split("\n").find((line) => line.startsWith("data:"));
    return JSON.parse(dataLine!.slice("data:".length));
  }
  return JSON.parse(text);
}

// Call one tool and return its result (content, structuredContent, isError).
// A tool that asks for confirmation (step 16) is called again with its token,
// as a client does after the user says yes. test/security.test.ts checks the
// asking itself, with callOnce.
export async function callTool(fetcher: Fetcher, name: string, args: Record<string, unknown>): Promise<any> {
  const result = await callOnce(fetcher, name, args);
  const token = confirmationTokenIn(result);
  return token ? callOnce(fetcher, name, { ...args, confirmationToken: token }) : result;
}

export async function callOnce(fetcher: Fetcher, name: string, args: Record<string, unknown>): Promise<any> {
  const body = await call(fetcher, "tools/call", { name, arguments: args });
  return body.result ?? body;
}

export function confirmationTokenIn(result: any): string | undefined {
  const text: string = result?.content?.[0]?.text ?? "";
  return text.startsWith("Confirmation needed.") ? text.split("confirmationToken set to ")[1] : undefined;
}
