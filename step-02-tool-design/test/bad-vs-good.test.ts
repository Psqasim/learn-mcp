import { createMcpHandler } from "agents/mcp/server";
import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createBadServer } from "../src/bad-design";

const PROTOCOL_VERSION = "2026-07-28";

// The bad server is never deployed, so the test builds its own handler for it.
const badHandler = createMcpHandler(createBadServer, { route: "/mcp" });

type Fetcher = (request: Request) => Promise<Response>;
const goodFetch: Fetcher = (request) => exports.default.fetch(request);
const badFetch: Fetcher = (request) => badHandler(request, env, createExecutionContext());

let nextId = 1;
async function call(fetcher: Fetcher, method: string, params: Record<string, unknown>): Promise<any> {
  // `any` because each test reads a different shape out of the JSON-RPC body.
  const request = new Request("http://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "bad-vs-good-tests", version: "0.2.0" },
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

const isRejected = (body: any) => body.error !== undefined || body.result?.isError === true;

describe("bad vs good tool design", () => {
  it("the bad tool tells the model nothing; the good one says what, when and how safe", async () => {
    const bad = (await call(badFetch, "tools/list", {})).result.tools[0];
    const good = (await call(goodFetch, "tools/list", {})).result.tools.find(
      (t: { name: string }) => t.name === "create_note",
    );

    expect(bad.description).toBeUndefined();
    expect(bad.annotations).toBeUndefined();
    expect(bad.inputSchema.required ?? []).not.toContain("account");

    expect(good.description).toContain("customer account");
    expect(good.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(good.inputSchema.required).toEqual(expect.arrayContaining(["account", "text"]));
  });

  it("the bad tool saves garbage and returns no id; the good one rejects it", async () => {
    const garbage = { account: "", text: 12345 };

    const bad = await call(badFetch, "tools/call", { name: "save", arguments: { data: garbage } });
    expect(bad.result.isError).toBeFalsy();
    expect(bad.result.content[0].text).toBe("ok");

    const good = await call(goodFetch, "tools/call", { name: "create_note", arguments: garbage });
    expect(isRejected(good)).toBe(true);
  });

  it("a note saved by the bad tool is invisible to list_notes", async () => {
    await call(badFetch, "tools/call", {
      name: "save",
      arguments: { data: { account: "Karachi Foods", text: "Saved the bad way." } },
    });

    const listed = await call(goodFetch, "tools/call", {
      name: "list_notes",
      arguments: { account: "Karachi Foods" },
    });
    expect(listed.result.structuredContent.total).toBe(0);
  });

  it("the bad tool fails with an opaque error; the good one says what to fix", async () => {
    const bad = await call(badFetch, "tools/call", { name: "save", arguments: { data: null } });
    expect(isRejected(bad)).toBe(true);
    expect(JSON.stringify(bad)).not.toContain("list_notes");

    const good = await call(goodFetch, "tools/call", {
      name: "get_note",
      arguments: { id: "00000000-0000-4000-8000-000000000000" },
    });
    expect(good.result.isError).toBe(true);
    expect(good.result.content[0].text).toContain("Call list_notes");
  });
});
