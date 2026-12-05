// A small MCP client for tests, signed in as a chosen identity.
//
// In production, index.ts verifies the OAuth token, looks up the role in D1
// and hands the identity to the MCP handler through ctx.props. These helpers
// do that last step directly, through the same handler and the same
// identityFromContext(), so the tests exercise the real per-request wiring
// without a real Google sign-in. The token check itself is tested separately
// against the deployed routing (see auth.test.ts).
import { createMcpHandler } from "agents/mcp/server";
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { identityFromContext, withIdentity, type Identity } from "../src/identity";
import { createServer } from "../src/server";

export const PROTOCOL_VERSION = "2026-07-28";

export type Fetcher = (request: Request) => Promise<Response>;

// Two users in two different companies, plus a member of user A's company.
export const USER_A: Identity = { userId: "user-a", orgId: "org-a", role: "admin" };
export const USER_B: Identity = { userId: "user-b", orgId: "org-b", role: "admin" };
export const MEMBER_OF_A: Identity = { userId: "user-c", orgId: "org-a", role: "member" };
// A company with no sales data (test/global-setup.ts seeds org-a and org-b only).
export const EMPTY_COMPANY: Identity = { userId: "user-d", orgId: "org-empty", role: "admin" };
// A member of a company of its own where create_order tests write, so new
// orders never change the counts other test files check for org-a and org-b.
export const WRITER: Identity = { userId: "user-w", orgId: "org-writer", role: "member" };

const handler = createMcpHandler(() => createServer(identityFromContext()), { route: "/mcp" });

// The same withIdentity() that index.ts uses after verifying a real token.
export function signedInAs(identity: Identity): Fetcher {
  return (request) => handler(request, env, withIdentity(createExecutionContext(), identity));
}

let nextId = 1;

// Send one JSON-RPC request the way a 2026-07-28 client does and return the
// body. `any` because each test reads a different shape out of the result.
//
// The headers repeat what the body says, so the server (and any proxy) can
// route the request without parsing JSON; they must agree with the body.
// There is no handshake since 2026-07-28: every request carries the protocol
// version, the client's identity and its capabilities in _meta.
export async function call(fetcher: Fetcher, method: string, params: Record<string, unknown>): Promise<any> {
  // Mcp-Name carries the tool or prompt name, or the resource URI.
  const name = typeof params.name === "string" ? params.name : params.uri;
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
          "io.modelcontextprotocol/clientInfo": { name: "step-06-tests", version: "0.6.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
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
export async function callTool(fetcher: Fetcher, name: string, args: Record<string, unknown>): Promise<any> {
  const body = await call(fetcher, "tools/call", { name, arguments: args });
  return body.result ?? body;
}
