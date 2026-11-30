import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Send one JSON-RPC request to the Worker's /mcp endpoint, exactly as a
// client would, and return the JSON-RPC response body.
const PROTOCOL_VERSION = "2026-07-28";

async function callMcp(id: number, method: string, params: Record<string, unknown>): Promise<any> {
  // `any` because each test reads a different shape out of the JSON-RPC result.
  const response = await exports.default.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      // The headers repeat what the body says, so the server (and any proxy)
      // can route the request without parsing JSON. They must agree with the body.
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      // For a tool call, the tool's name goes in a header too.
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      // Since 2026-07-28 there is no handshake: every request carries the
      // protocol version, the client's identity and its capabilities in _meta.
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "step-01-tests", version: "0.1.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  if (response.status !== 200) {
    // Show the server's reason, so a failure is easy to diagnose.
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }

  // The handler may answer as plain JSON or as a short event stream.
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const dataLine = text.split("\n").find((line) => line.startsWith("data:"));
    return JSON.parse(dataLine!.slice("data:".length));
  }
  return JSON.parse(text);
}

describe("learn-mcp-step-01", () => {
  it("lists exactly the two tools", async () => {
    const body = await callMcp(1, "tools/list", {});
    const names = body.result.tools.map((tool: { name: string }) => tool.name).sort();
    expect(names).toEqual(["get_time", "greet"]);
  });

  it("keeps no state between requests: 20 concurrent greets each get their own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same Worker.
    const bodies = await Promise.all(
      names.map((name, i) => callMcp(100 + i, "tools/call", { name: "greet", arguments: { name } })),
    );

    bodies.forEach((body, i) => {
      expect(body.id).toBe(100 + i);
      expect(body.result.structuredContent).toEqual({ greeting: `Hello, ${names[i]}!` });
    });
  });

  it("uses UTC when get_time is called without a timezone", async () => {
    const body = await callMcp(3, "tools/call", { name: "get_time", arguments: {} });
    expect(body.result.isError).toBeFalsy();
    expect(body.result.structuredContent.timezone).toBe("UTC");
  });

  it("rejects an empty name before greet runs", async () => {
    const body = await callMcp(4, "tools/call", { name: "greet", arguments: { name: "" } });
    // The SDK may report a schema failure as a JSON-RPC error or as an
    // isError tool result. Either way, no greeting may be produced.
    const rejected = body.error !== undefined || body.result?.isError === true;
    expect(rejected).toBe(true);
    expect(body.result?.structuredContent).toBeUndefined();
  });

  it("returns a recoverable error for an unknown timezone", async () => {
    const body = await callMcp(2, "tools/call", {
      name: "get_time",
      arguments: { timezone: "Mars/Base" },
    });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toContain("not a known IANA timezone");
  });
});
