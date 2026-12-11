// The eval set must stay true to the server: a renamed tool, argument or
// widget fails here, before anyone pays for a model to find out.
import { beforeAll, describe, expect, it } from "vitest";
import prompts from "../evals/prompts.json";
import { gradeCall, resultsTable } from "../lib/eval-grade.mjs";
import type { TenantContext } from "../src/tenant";
import { call, signedInAs } from "./mcp-client";

interface Case {
  id: number;
  who: string;
  prompt: string;
  tools: string[];
  args: Record<string, string>;
  widget: string | null;
  live?: boolean;
}
const cases = prompts as unknown as Case[];

const BOSS: TenantContext = { orgId: "org-a", userId: "eval-boss", role: "admin", tier: "shared", requestId: "evals" };
let tools: Map<string, any>;

beforeAll(async () => {
  const listed = (await call(signedInAs(BOSS), "tools/list", {})).result.tools;
  tools = new Map(listed.map((t: any) => [t.name, t]));
});

describe("the eval set", () => {
  it("has 45 different prompts from a manager and staff", () => {
    expect(new Set(cases.map((c) => c.prompt)).size).toBe(45);
    expect(new Set(cases.map((c) => c.who))).toEqual(new Set(["manager", "staff"]));
  });

  it("names only tools, arguments and widgets the server really has", () => {
    for (const one of cases) {
      for (const name of one.tools) expect(tools.has(name), `${one.id}: ${name}`).toBe(true);
      const first = tools.get(one.tools[0]!);
      for (const key of Object.keys(one.args)) {
        expect(Object.keys(first.inputSchema.properties), `${one.id}: ${key}`).toContain(key);
      }
      if (one.widget) expect(first._meta?.ui?.resourceUri, `${one.id}`).toContain(one.widget);
      else if (one.tools.length === 1) expect(first._meta?.ui?.resourceUri, `${one.id}`).toBeUndefined();
    }
  });

  it("runs only reading tools in the live part", () => {
    for (const one of cases.filter((c) => c.live)) {
      for (const name of one.tools) expect(tools.get(name).annotations.readOnlyHint, name).toBe(true);
    }
  });
});

describe("grading", () => {
  const expected = { tools: ["list_orders"], args: { customer: "Ali General Store" } };

  it("passes the right tool and argument, whatever the letter case", () => {
    const graded = gradeCall(expected, [{ name: "list_orders", input: { customer: "ali general store", limit: 5 } }]);
    expect(graded.pass).toBe(true);
  });

  it("fails another tool, a missing argument and no call at all", () => {
    expect(gradeCall(expected, [{ name: "get_sales_summary", input: {} }]).pass).toBe(false);
    expect(gradeCall(expected, [{ name: "list_orders", input: {} }]).pass).toBe(false);
    expect(gradeCall(expected, []).chose).toBe("(no tool)");
  });

  it("writes a count of passes", () => {
    const rows = [{ id: 1, prompt: "p", ...gradeCall(expected, []) }];
    expect(resultsTable("Choice only", rows)).toContain("0 of 1");
  });
});
