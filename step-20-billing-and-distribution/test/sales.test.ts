// The three sales tools against the real Neon `test` branch, seeded by
// test/global-setup.ts. Company A holds a copy of the demo data, so the
// numbers below are the demo company's numbers (see db/demo/*.sql).
import { describe, expect, it } from "vitest";
import { ORDER_SQL, SUMMARY_SQL } from "../src/orders";
import { DASHBOARD_SQL } from "../src/dashboard";
import { OPTIONS_SQL } from "../src/order-form";
import { PLAYBOOK_SQL } from "../src/playbook";
import { IMPORT_SQL } from "../src/imports";
import { EVENT_SQL } from "../src/events";
import { AUDIT_SQL } from "../src/guard";
import { REPORT_SQL } from "../src/reports";
import { COMPARISONS, MULTI_PRODUCT_ROWS_SQL, QUESTION_NAMES, QUESTIONS, SCHEMA_SQL } from "../src/sales";
import { call, callTool, signedInAs, USER_A, USER_B } from "./mcp-client";

const asA = signedInAs(USER_A);

describe("the SQL is ours and always scoped to the company", () => {
  it("every data query filters on org_id = $1", () => {
    const queries = [
      ...Object.values(QUESTIONS).map((q) => q.sql),
      ...Object.values(COMPARISONS).flatMap((c) => [c.flatSql, c.normalizedSql]),
      MULTI_PRODUCT_ROWS_SQL,
      SCHEMA_SQL.rowCounts,
      ...Object.values(ORDER_SQL),
      ...Object.values(SUMMARY_SQL),
      ...Object.values(DASHBOARD_SQL),
      ...Object.values(OPTIONS_SQL),
      PLAYBOOK_SQL.read,
      IMPORT_SQL.find,
      IMPORT_SQL.stop,
      IMPORT_SQL.customers,
      IMPORT_SQL.status,
      IMPORT_SQL.failures,
      REPORT_SQL.find,
      REPORT_SQL.newest,
      REPORT_SQL.page,
      REPORT_SQL.step,
      REPORT_SQL.save,
      REPORT_SQL.publish,
      REPORT_SQL.end,
      REPORT_SQL.status,
      REPORT_SQL.count,
      REPORT_SQL.ask,
      REPORT_SQL.resume,
      REPORT_SQL.cancel,
      EVENT_SQL.target,
      EVENT_SQL.month,
      EVENT_SQL.pending,
      EVENT_SQL.published,
      EVENT_SQL.find,
      EVENT_SQL.recent,
      EVENT_SQL.latest,
      EVENT_SQL.after,
      AUDIT_SQL.recent,
    ];
    for (const sql of queries) expect(sql).toContain("org_id = $1");
  });

  it("marks all three sales tools read-only", async () => {
    const tools = (await call(asA, "tools/list", {})).result.tools;
    for (const name of ["describe_schema", "answer_business_question", "compare_designs"]) {
      const tool = tools.find((t: { name: string }) => t.name === name);
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.annotations.destructiveHint).toBe(false);
    }
  });

  it("takes no SQL: the question is an enum, and anything else is refused", async () => {
    const result = await callTool(asA, "answer_business_question", { question: "SELECT * FROM sales.customers" });
    expect(result.isError ?? Boolean(result.error)).toBe(true);
  });

  it("refuses a limit above 20", async () => {
    const result = await callTool(asA, "answer_business_question", { question: "top_customers", limit: 500 });
    expect(result.isError ?? Boolean(result.error)).toBe(true);
  });
});

describe("answer_business_question", () => {
  it("runs every one of the ten questions without an error", async () => {
    expect(QUESTION_NAMES).toHaveLength(10);
    for (const question of QUESTION_NAMES) {
      const result = await callTool(asA, "answer_business_question", { question });
      expect(result.isError, question).toBeFalsy();
      expect(result.structuredContent.question).toBe(question);
    }
  }, 90_000); // ten calls, each with its own connections to Neon (plan check included)

  it("sales_summary counts the demo company's 148 orders", async () => {
    const result = await callTool(asA, "answer_business_question", { question: "sales_summary" });
    const [summary] = result.structuredContent.rows;
    expect(summary.orders).toBe(148);
    expect(summary.first_order).toMatch(/^2025-12-\d{2}$/); // the sheet starts in December 2025
    expect(summary.last_order).toMatch(/^2026-11-\d{2}$/); // and ends in November 2026
    expect(typeof summary.revenue).toBe("string"); // exact decimal, not a float
  });

  it("top_customers answers \"who bought the most?\" with 5 rows by default, highest first", async () => {
    const result = await callTool(asA, "answer_business_question", { question: "top_customers" });
    const rows = result.structuredContent.rows;
    expect(rows).toHaveLength(5);
    const revenues = rows.map((r: { revenue: string }) => Number(r.revenue));
    expect(revenues).toEqual([...revenues].sort((x, y) => y - x));
  });

  it("price_changes finds Basmati Rice, sold at 1450.00 and 1550.00 (the copy on purpose)", async () => {
    const result = await callTool(asA, "answer_business_question", { question: "price_changes" });
    expect(result.structuredContent.rows).toEqual([
      {
        product: "Basmati Rice 5kg",
        list_price: "1550.00",
        lowest_sold_at: "1450.00",
        highest_sold_at: "1550.00",
        different_prices: 2,
      },
    ]);
  });

  it("customers_by_last_order puts Iqbal Store, quiet since September, first", async () => {
    const result = await callTool(asA, "answer_business_question", { question: "customers_by_last_order" });
    const rows = result.structuredContent.rows;
    expect(rows).toHaveLength(9);
    expect(rows[0]).toMatchObject({ customer: "Iqbal Store", city: "Quetta", last_order: "2026-09-02", orders: 1 });
  });
});

describe("describe_schema", () => {
  it("lists the five tables with the company's row counts", async () => {
    const result = await callTool(asA, "describe_schema", {});
    expect(result.isError).toBeFalsy();
    const counts = Object.fromEntries(
      result.structuredContent.tables.map((t: { name: string; rowsForYourCompany: number }) => [
        t.name,
        t.rowsForYourCompany,
      ]),
    );
    expect(counts).toEqual({
      "sales.categories": 5,
      "sales.products": 10,
      "sales.customers": 9,
      "sales.orders": 148,
      "sales.order_items": 296,
    });
  });

  it("shows org_id in every table and in every foreign key", async () => {
    const result = await callTool(asA, "describe_schema", {});
    for (const table of result.structuredContent.tables) {
      expect(table.columns.map((c: { name: string }) => c.name)).toContain("org_id");
      for (const constraint of table.constraints) {
        if (constraint.definition.startsWith("FOREIGN KEY")) {
          expect(constraint.definition).toMatch(/^FOREIGN KEY \(org_id, /);
        }
      }
    }
  });
});

describe("compare_designs", () => {
  it("customer_cities: the sheet gives Bilal Traders two cities, the table one", async () => {
    const result = await callTool(asA, "compare_designs", { comparison: "customer_cities" });
    const { flatSheet, normalized, finding } = result.structuredContent;
    expect(flatSheet.find((r: { customer: string }) => r.customer === "Bilal Traders")).toMatchObject({
      cities: "Gujranwala | Lahore",
      city_count: 2,
    });
    expect(normalized.find((r: { customer: string }) => r.customer === "Bilal Traders")).toEqual({
      customer: "Bilal Traders",
      city: "Lahore",
    });
    expect(finding).toContain("1 customer(s) more than one city (Bilal Traders)");
  });

  it("customer_cities: two shops that share a name (different emails) are two shops, not one with two cities", async () => {
    // Company B's sheet has Twin Mart in Sialkot and Twin Mart in Sukkur, with different emails.
    const result = await callTool(signedInAs(USER_B), "compare_designs", { comparison: "customer_cities" });
    const twins = result.structuredContent.flatSheet.filter((r: { customer: string }) => r.customer === "Twin Mart");
    expect(twins).toHaveLength(2);
    for (const twin of twins) expect(twin.city_count).toBe(1);
    expect(result.structuredContent.finding).not.toContain("Twin Mart");
  });

  it("product_categories: 13 sheet cells and a Tea with two categories, against 10 products", async () => {
    const result = await callTool(asA, "compare_designs", { comparison: "product_categories" });
    const { flatSheet, normalized, finding } = result.structuredContent;
    expect(flatSheet).toHaveLength(13);
    expect(normalized).toHaveLength(10);
    expect(finding).toContain("3 of them hold several products in one cell");
    expect(finding).toContain("(Tea 450g)");
  });

  it("revenue_by_category: the sheet misses the 3 multi-product rows, worth 11510.00", async () => {
    const result = await callTool(asA, "compare_designs", { comparison: "revenue_by_category" });
    const { flatSheet, normalized, finding } = result.structuredContent;
    expect(flatSheet.map((r: { category: string }) => r.category)).toContain("Beverage"); // the typo is its own category
    expect(flatSheet).toHaveLength(6);
    expect(normalized).toHaveLength(5);
    expect(finding).toContain("leaving out 3 row(s)");
    expect(finding).toContain("a difference of 11510.00");
  });
});
