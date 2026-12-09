// Step 17: what the server writes about itself, and what it must never write.
import { exports } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorClass } from "../src/observe";
import type { TenantContext } from "../src/tenant";
import { callOnce, signedInAs } from "./mcp-client";

const WHO: TenantContext = { orgId: "org-a", userId: "obs-user", role: "admin", tier: "shared", requestId: "obs-req-1" };
const SECRET_TEXT = "Zebra Confidential Traders";

function capture() {
  const lines: string[] = [];
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.map(String).join(" ")));
  }
  const events = (name: string) =>
    lines.flatMap((line) => (line.startsWith(`{"event":"${name}"`) ? [JSON.parse(line)] : []));
  return { lines, events };
}

afterEach(() => vi.restoreAllMocks());

describe("structured logs", () => {
  it("writes one line per tool call, with ids and outcome and no argument or result", async () => {
    const log = capture();
    const result = await callOnce(signedInAs(WHO), "list_orders", { customer: SECRET_TEXT });
    expect(result.isError).toBeFalsy();
    expect(log.events("tool_call")).toEqual([
      expect.objectContaining({ tool: "list_orders", org: "org-a", user: "obs-user", requestId: "obs-req-1", result: "ok" }),
    ]);
    expect(log.events("tool_call")[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(log.lines.join("\n")).not.toContain(SECRET_TEXT);
  });

  it("says why a call did not succeed", async () => {
    const log = capture();
    await callOnce(signedInAs(WHO), "remove_member", { userRef: "nobody00" });
    const [line] = log.events("tool_call");
    expect(line.result).not.toBe("ok");
    expect(line.errorType).toBe("tool_refusal");
  });

  it("logs a request refused before any tool, without the token", async () => {
    const log = capture();
    const response = await exports.default.fetch(
      new Request("http://localhost:8787/mcp", {
        method: "POST",
        headers: { authorization: "Bearer not-a-real-token", "mcp-method": "tools/call", "mcp-name": "list_orders" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(401);
    expect(log.events("mcp_request")).toEqual([
      expect.objectContaining({ method: "tools/call", name: "list_orders", status: 401 }),
    ]);
    expect(log.lines.join("\n")).not.toContain("not-a-real-token");
  });
});

describe("failures", () => {
  it("are logged by class and code, never by message", () => {
    const failed = Object.assign(new Error(`duplicate key value (name)=(${SECRET_TEXT})`), { code: "23505" });
    expect(errorClass(failed)).toBe("Error 23505");
    expect(errorClass(new TypeError(SECRET_TEXT))).toBe("TypeError");
    expect(errorClass(Object.assign(new Error("x"), { code: SECRET_TEXT }))).toBe("Error");
    expect(errorClass(SECRET_TEXT)).toBe("UnknownError");
  });

  it("keep the message out of a tool call's log when the database fails", async () => {
    const log = capture();
    vi.spyOn(Client.prototype, "query").mockRejectedValue(new Error(`bad value ${SECRET_TEXT}`));
    const result = await callOnce(signedInAs(WHO), "list_orders", {});
    expect(result.isError).toBe(true);
    expect(log.lines.join("\n")).toContain("Sales database error: Error");
    expect(log.lines.join("\n")).not.toContain(SECRET_TEXT);
  });
});
