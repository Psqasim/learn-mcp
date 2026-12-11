// Tenant isolation: no tool takes a company or user id, only an admin can call
// the admin tool, and no company ever sees another company's sales.
//
// The sales tests run against the real Neon `test` branch, seeded by
// test/global-setup.ts: company B has a customer, "Zeta Only-B Store", with a
// huge order that company A does not have. If Zeta ever appears in an answer
// for company A, or company A's totals change, data has leaked.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { QUESTION_NAMES } from "../src/sales";
import { call, callTool, EMPTY_COMPANY, MEMBER_OF_A, signedInAs, USER_A, USER_B } from "./mcp-client";

const asA = signedInAs(USER_A);
const asB = signedInAs(USER_B);
const asMemberOfA = signedInAs(MEMBER_OF_A);
const asEmptyCompany = signedInAs(EMPTY_COMPANY);

const ONLY_B = "Zeta Only-B Store";

describe("the company always comes from the verified identity", () => {
  it("never takes a company or user id as tool input", async () => {
    const tools = (await call(asA, "tools/list", {})).result.tools;
    for (const tool of tools) {
      const fields = Object.keys(tool.inputSchema.properties ?? {});
      for (const forbidden of ["orgId", "org_id", "organizationId", "userId", "user_id", "companyId", "tenantId"]) {
        expect(fields).not.toContain(forbidden);
      }
    }
  });
});

describe("list_company_members is for admins only", () => {
  beforeAll(async () => {
    // Two people in company A: user A (admin) and user C (member).
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind(USER_A.userId, "Ayesha Admin", "ayesha@example.test", now, now),
      env.DB.prepare(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind(MEMBER_OF_A.userId, "Bilal Member", "bilal@example.test", now, now),
      env.DB.prepare(`INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`).bind(
        USER_A.orgId,
        "Personal workspace",
        "personal-a",
        now,
      ),
      env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind(
        "m-a",
        USER_A.orgId,
        USER_A.userId,
        "admin",
        now,
      ),
      env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind(
        "m-c",
        USER_A.orgId,
        MEMBER_OF_A.userId,
        "member",
        now,
      ),
    ]);
  });

  it("refuses a member with a clear 403-style error", async () => {
    const result = await callTool(asMemberOfA, "list_company_members", {});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("403");
    expect(result.content[0].text).toContain("only company admins");
  });

  it("lists an admin's company members by name and role, never by email", async () => {
    const result = await callTool(asA, "list_company_members", {});
    expect(result.isError).toBeFalsy();
    const members = result.structuredContent.members;
    expect(members.map((m: { name: string }) => m.name).sort()).toEqual(["Ayesha Admin", "Bilal Member"]);
    expect(JSON.stringify(result)).not.toContain("@");
  });

  it("shows an admin of another company none of company A's people", async () => {
    const result = await callTool(asB, "list_company_members", {});
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.members).toEqual([]);
  });
});

describe("no company ever sees another company's sales", () => {
  it("company B's own top customer is its private customer", async () => {
    const result = await callTool(asB, "answer_business_question", { question: "top_customers" });
    expect(result.structuredContent.rows[0]).toMatchObject({ customer: ONLY_B, revenue: "1550000.00" });
  });

  it("company A never sees company B's customer, in any of the ten questions", async () => {
    for (const question of QUESTION_NAMES) {
      const result = await callTool(asA, "answer_business_question", { question, limit: 20 });
      expect(result.isError, question).toBeFalsy();
      expect(JSON.stringify(result), question).not.toContain("Zeta");
    }
  }, 90_000); // ten calls, each with its own connections to Neon (plan check included)

  it("company A's totals are its own: 148 orders, while company B has 149", async () => {
    const a = await callTool(asA, "answer_business_question", { question: "sales_summary" });
    const b = await callTool(asB, "answer_business_question", { question: "sales_summary" });
    expect(a.structuredContent.rows[0].orders).toBe(148);
    expect(b.structuredContent.rows[0].orders).toBe(149);
    expect(Number(b.structuredContent.rows[0].revenue) - Number(a.structuredContent.rows[0].revenue)).toBe(1550000);
  });

  it("company A never sees company B's sheet or tables in compare_designs", async () => {
    for (const comparison of ["customer_cities", "product_categories", "revenue_by_category"]) {
      const result = await callTool(asA, "compare_designs", { comparison });
      expect(result.isError, comparison).toBeFalsy();
      expect(JSON.stringify(result), comparison).not.toContain("Zeta");
    }
    const b = await callTool(asB, "compare_designs", { comparison: "customer_cities" });
    expect(JSON.stringify(b)).toContain(ONLY_B);
  });

  it("describe_schema counts only the caller's own rows", async () => {
    const a = await callTool(asA, "describe_schema", {});
    const b = await callTool(asB, "describe_schema", {});
    // `any`: callTool returns the raw JSON-RPC result, whose shape each test reads differently.
    const customers = (result: any) =>
      result.structuredContent.tables.find((t: { name: string }) => t.name === "sales.customers").rowsForYourCompany;
    expect(customers(a)).toBe(9);
    expect(customers(b)).toBe(10);
  });

  it("a company with no data gets empty answers, not someone else's", async () => {
    const top = await callTool(asEmptyCompany, "answer_business_question", { question: "top_customers" });
    expect(top.isError).toBeFalsy();
    expect(top.structuredContent.rows).toEqual([]);

    const summary = await callTool(asEmptyCompany, "answer_business_question", { question: "sales_summary" });
    expect(summary.structuredContent.rows[0]).toMatchObject({ orders: 0, units_sold: 0, revenue: "0.00" });

    const schema = await callTool(asEmptyCompany, "describe_schema", {});
    for (const table of schema.structuredContent.tables) expect(table.rowsForYourCompany).toBe(0);

    const compare = await callTool(asEmptyCompany, "compare_designs", { comparison: "customer_cities" });
    expect(compare.structuredContent.flatSheet).toEqual([]);
    expect(compare.structuredContent.finding).toContain("no sales data yet");
  });

  it("a member (not only an admin) can read their own company's sales", async () => {
    const asMember = await callTool(asMemberOfA, "answer_business_question", { question: "sales_summary" });
    const asAdmin = await callTool(asA, "answer_business_question", { question: "sales_summary" });
    expect(asMember.isError).toBeFalsy();
    expect(asMember.structuredContent.rows).toEqual(asAdmin.structuredContent.rows);
  });
});
