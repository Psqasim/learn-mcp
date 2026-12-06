// list_orders and get_sales_summary against the real Neon test database
// (stockroom_test), through the HYPERDRIVE binding as the connector role. Company A
// holds a copy of the demo company: 148 orders from December 2025 to
// November 2026, 10 products and 9 customers.
import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor } from "../src/orders";
import { callTool, signedInAs, USER_A, USER_B } from "./mcp-client";

const asA = signedInAs(USER_A);
const asB = signedInAs(USER_B);

type Order = { order_number: string; order_date: string; customer: string; order_total: string };

describe("list_orders", () => {
  it("returns the first 20 orders, newest first, with totals for all 148 and a cursor", async () => {
    const result = await callTool(asA, "list_orders", {});
    expect(result.isError).toBeFalsy();
    const { orders, nextCursor, totals } = result.structuredContent;
    expect(orders).toHaveLength(20);
    expect(totals.orders).toBe(148);
    expect(nextCursor).toEqual(expect.any(String));
    const dates = orders.map((o: Order) => o.order_date);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(orders[0]).not.toHaveProperty("order_id"); // internal keys stay inside the cursor
  });

  it("pages through all 148 orders exactly once, then stops", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const result = await callTool(asA, "list_orders", { limit: 50, ...(cursor ? { cursor } : {}) });
      expect(result.isError).toBeFalsy();
      seen.push(...result.structuredContent.orders.map((o: Order) => o.order_number));
      cursor = result.structuredContent.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3); // 50 + 50 + 48
    expect(seen).toHaveLength(148);
    expect(new Set(seen).size).toBe(148); // no order twice, none skipped
  });

  it("filters by customer, product and date range", async () => {
    const byCustomer = await callTool(asA, "list_orders", { customer: "bilal traders", limit: 50 });
    expect(byCustomer.structuredContent.orders.length).toBeGreaterThan(0);
    for (const o of byCustomer.structuredContent.orders) expect(o.customer).toBe("Bilal Traders");

    const byProduct = await callTool(asA, "list_orders", { product: "Basmati Rice 5kg", limit: 50 });
    expect(byProduct.structuredContent.totals.orders).toBeGreaterThan(0);
    expect(byProduct.structuredContent.totals.orders).toBeLessThan(148);

    const march = await callTool(asA, "list_orders", { from: "2026-03-01", to: "2026-03-31", limit: 50 });
    expect(march.structuredContent.orders.length).toBeGreaterThan(0);
    for (const o of march.structuredContent.orders) expect(o.order_date).toMatch(/^2026-03-/);
  });

  it("the totals match the sum of the pages", async () => {
    const result = await callTool(asA, "list_orders", { from: "2026-01-01", to: "2026-01-31", limit: 50 });
    const { orders, totals, nextCursor } = result.structuredContent;
    expect(nextCursor).toBeNull();
    expect(orders).toHaveLength(totals.orders);
    const cents = orders.reduce((sum: number, o: Order) => sum + Math.round(Number(o.order_total) * 100), 0);
    expect(cents).toBe(Math.round(Number(totals.revenue) * 100));
  });

  it("refuses a cursor it didn't make, and a backwards date range", async () => {
    const badCursor = await callTool(asA, "list_orders", { cursor: "not-a-cursor" });
    expect(badCursor.isError).toBe(true);
    expect(badCursor.content[0].text).toContain("cursor isn't valid");

    const backwards = await callTool(asA, "list_orders", { from: "2026-05-01", to: "2026-04-01" });
    expect(backwards.isError).toBe(true);
    expect(backwards.content[0].text).toContain("from (2026-05-01) is after to (2026-04-01)");

    const tooMany = await callTool(asA, "list_orders", { limit: 500 });
    expect(tooMany.isError ?? Boolean(tooMany.error)).toBe(true);
  });

  it("a cursor round-trips, and junk decodes to null", () => {
    expect(decodeCursor(encodeCursor({ date: "2026-11-30", id: 42 }))).toEqual({ date: "2026-11-30", id: 42 });
    const junk = [
      "",
      "abc",
      btoa("[1,2]"),
      btoa('["2026-01-01",-1]'),
      btoa('["2026-13-45",1]'), // looks like a date, isn't one
      btoa('["2026-02-30",1]'), // a day February doesn't have
      btoa('["2026-01-01",2147483648]'), // one past the largest Postgres integer
    ];
    for (const value of junk) expect(decodeCursor(value), value).toBeNull();
  });

  it("company B's customer looks exactly like a customer that doesn't exist, to company A", async () => {
    const otherCompany = await callTool(asA, "list_orders", { customer: "Zeta Only-B Store" });
    const nobody = await callTool(asA, "list_orders", { customer: "Nobody Store" });
    expect(otherCompany.structuredContent.totals.orders).toBe(0);
    expect(otherCompany.content[0].text).toBe(nobody.content[0].text);

    // B sees its own customer.
    const own = await callTool(asB, "list_orders", { customer: "Zeta Only-B Store" });
    expect(own.structuredContent.orders).toEqual([
      expect.objectContaining({ order_number: "SO-ZETA-1", order_total: "1550000.00" }),
    ]);
  });
});

describe("get_sales_summary", () => {
  it("by month: 12 months, newest first, adding up to the company's revenue", async () => {
    const result = await callTool(asA, "get_sales_summary", { groupBy: "month", limit: 50 });
    expect(result.isError).toBeFalsy();
    const { groups, totalGroups } = result.structuredContent;
    expect(totalGroups).toBe(12);
    expect(groups[0].month).toBe("2026-11");
    expect(groups.at(-1).month).toBe("2025-12");

    const all = await callTool(asA, "answer_business_question", { question: "sales_summary" });
    const cents = groups.reduce((sum: number, g: { revenue: string }) => sum + Math.round(Number(g.revenue) * 100), 0);
    expect(cents).toBe(Math.round(Number(all.structuredContent.rows[0].revenue) * 100));
  });

  it("by product: the top 3 of 10, biggest revenue first", async () => {
    const result = await callTool(asA, "get_sales_summary", { groupBy: "product", limit: 3 });
    const { groups, totalGroups } = result.structuredContent;
    expect(totalGroups).toBe(10);
    expect(groups).toHaveLength(3);
    const revenues = groups.map((g: { revenue: string }) => Number(g.revenue));
    expect(revenues).toEqual([...revenues].sort((x, y) => y - x));
  });

  it("by customer within a range, and an empty range says so", async () => {
    const all = await callTool(asA, "get_sales_summary", { groupBy: "customer" });
    expect(all.structuredContent.totalGroups).toBe(9);

    const none = await callTool(asA, "get_sales_summary", { groupBy: "customer", from: "2030-01-01" });
    expect(none.structuredContent.totalGroups).toBe(0);
    expect(none.content[0].text).toBe("Your company has no sales in this range.");
  });

  it("refuses a grouping it doesn't know", async () => {
    const result = await callTool(asA, "get_sales_summary", { groupBy: "city" });
    expect(result.isError ?? Boolean(result.error)).toBe(true);
  });
});
