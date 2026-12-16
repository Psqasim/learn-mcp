// Step 17: what the server writes about itself, and what it must never write.
import { BILLING_SQL } from "../src/billing";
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
    const result = await callOnce(signedInAs(WHO), "get_stock_levels", { search: SECRET_TEXT });
    expect(result.isError).toBeFalsy();
    expect(log.events("tool_call")).toEqual([
      expect.objectContaining({ tool: "get_stock_levels", org: "org-a", user: "obs-user", requestId: "obs-req-1", result: "ok" }),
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
    const response = await exports.default!.fetch(
      new Request("http://localhost:8787/mcp", {
        method: "POST",
        headers: { authorization: "Bearer not-a-real-token", "mcp-method": "tools/call", "mcp-name": "get_stock_levels" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(401);
    expect(log.events("mcp_request")).toEqual([
      expect.objectContaining({ method: "tools/call", name: "get_stock_levels", status: 401 }),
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
    // The plan check (step 20) works; everything the tool itself runs fails.
    const real = Client.prototype.query as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, ...args: unknown[]) {
      const sql = String(args[0]);
      if (sql === BILLING_SQL.plan || /^(BEGIN|COMMIT|ROLLBACK|SELECT set_config)/.test(sql)) return real.apply(this, args);
      return Promise.reject(new Error(`bad value ${SECRET_TEXT}`));
    } as never);
    const result = await callOnce(signedInAs(WHO), "get_stock_levels", {});
    expect(result.isError).toBe(true);
    expect(log.lines.join("\n")).toContain("Inventory database error: Error");
    expect(log.lines.join("\n")).not.toContain(SECRET_TEXT);
  });

  it("run nothing when the plan can't be checked", async () => {
    const log = capture();
    vi.spyOn(Client.prototype, "query").mockRejectedValue(new Error(`bad value ${SECRET_TEXT}`));
    const result = await callOnce(signedInAs(WHO), "get_stock_levels", {});
    expect(result.content[0].text).toContain("plan can't be checked");
    expect(log.lines.join("\n")).not.toContain(SECRET_TEXT);
  });
});
