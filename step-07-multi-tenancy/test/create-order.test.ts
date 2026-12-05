// create_order against the real Neon `step-07-test` branch, as the connector
// role. All writes go to org-writer (see global-setup.ts), so the counts the
// other test files check for org-a and org-b never change.
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { call, callTool, signedInAs, WRITER } from "./mcp-client";

const asWriter = signedInAs(WRITER);

async function orderCount(): Promise<number> {
  const result = await callTool(asWriter, "list_orders", { limit: 1 });
  return result.structuredContent.totals.orders;
}

describe("create_order", () => {
  it("is marked as a write that only adds, and isn't idempotent", async () => {
    const tools = (await call(asWriter, "tools/list", {})).result.tools;
    const tool = tools.find((t: { name: string }) => t.name === "create_order");
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
  });

  it("records an order with every line at today's list price, and a member may do it", async () => {
    const before = await orderCount();
    const result = await callTool(asWriter, "create_order", {
      customer: "bilal traders",
      items: [
        { product: "Basmati Rice 5kg", quantity: 2 },
        { product: "sugar 1kg", quantity: 10 },
      ],
      orderDate: "2026-12-01",
    });
    expect(result.isError).toBeFalsy();
    const order = result.structuredContent;
    expect(order).toMatchObject({ customer: "Bilal Traders", orderDate: "2026-12-01" });
    expect(order.orderNumber).toMatch(/^SO-20261201-[0-9A-F]{8}$/);
    // Basmati's list price is 1550.00 (its latest sale), not the 1450.00 it once sold for.
    expect(order.lines).toContainEqual({
      product: "Basmati Rice 5kg",
      quantity: 2,
      unit_price: "1550.00",
      line_total: "3100.00",
    });
    expect(order.lines).toHaveLength(2);
    expect(await orderCount()).toBe(before + 1);

    // The new order is there to list, with the same total.
    const listed = await callTool(asWriter, "list_orders", { from: "2026-12-01", to: "2026-12-01" });
    expect(listed.structuredContent.orders).toContainEqual(
      expect.objectContaining({ order_number: order.orderNumber, order_total: order.orderTotal }),
    );
  });

  it("finds the customer by email when two customers share a name", async () => {
    const ambiguous = await callTool(asWriter, "create_order", {
      customer: "Twin Mart",
      items: [{ product: "Sugar 1kg", quantity: 1 }],
    });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.content[0].text).toContain("2 customers are named");

    const byEmail = await callTool(asWriter, "create_order", {
      customer: "south@twin-mart.example",
      items: [{ product: "Sugar 1kg", quantity: 1 }],
    });
    expect(byEmail.isError).toBeFalsy();
    expect(byEmail.structuredContent).toMatchObject({ customer: "Twin Mart", city: "Sukkur" });
  });

  it("saves nothing when one product is unknown", async () => {
    const before = await orderCount();
    const result = await callTool(asWriter, "create_order", {
      customer: "Bilal Traders",
      items: [
        { product: "Sugar 1kg", quantity: 1 },
        { product: "Golden Apples", quantity: 1 },
      ],
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('No product named "Golden Apples"');
    expect(result.content[0].text).toContain("Nothing was saved.");
    expect(await orderCount()).toBe(before);
  });

  it("refuses a product name that matches two products differing only in letter case, and saves nothing", async () => {
    const before = await orderCount();
    const result = await callTool(asWriter, "create_order", {
      customer: "Bilal Traders",
      items: [
        { product: "Sugar 1kg", quantity: 1 },
        { product: "detergent 1kg", quantity: 1 },
      ],
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("More than one product matches");
    expect(result.content[0].text).toContain("Nothing was saved.");
    expect(await orderCount()).toBe(before);
  });

  it("another company's customer is refused in exactly the words for one that doesn't exist", async () => {
    const items = [{ product: "Sugar 1kg", quantity: 1 }];
    const otherCompany = await callTool(asWriter, "create_order", { customer: "Zeta Only-B Store", items });
    const nobody = await callTool(asWriter, "create_order", { customer: "Nobody Store", items });
    expect(otherCompany.isError).toBe(true);
    expect(otherCompany.content[0].text.replace("Zeta Only-B Store", "X")).toBe(
      nobody.content[0].text.replace("Nobody Store", "X"),
    );
  });

  it("refuses bad input before touching the database", async () => {
    const cases: Record<string, unknown>[] = [
      { customer: "Bilal Traders", items: [] }, // no lines
      { customer: "Bilal Traders", items: [{ product: "Sugar 1kg", quantity: 0 }] }, // zero units
      { customer: "Bilal Traders", items: [{ product: "Sugar 1kg", quantity: 1.5 }] }, // half a unit
      {
        customer: "Bilal Traders",
        items: [
          { product: "Sugar 1kg", quantity: 1 },
          { product: "SUGAR 1KG", quantity: 2 },
        ],
      }, // the same product twice
      { customer: "", items: [{ product: "Sugar 1kg", quantity: 1 }] }, // no customer
      { customer: "Bilal Traders", items: [{ product: "Sugar 1kg", quantity: 1 }], orderDate: "2026-02-30" },
    ];
    for (const args of cases) {
      const result = await callTool(asWriter, "create_order", args);
      expect(result.isError ?? Boolean(result.error), JSON.stringify(args)).toBe(true);
    }

    const future = await callTool(asWriter, "create_order", {
      customer: "Bilal Traders",
      items: [{ product: "Sugar 1kg", quantity: 1 }],
      orderDate: "2099-01-01",
    });
    expect(future.isError).toBe(true);
    expect(future.content[0].text).toContain("is in the future");
  });
});

describe("forTenant's transaction", () => {
  it("rolls back an order row that was written before a later step failed", async () => {
    const orderNumber = `SO-ROLLBACK-${crypto.randomUUID().slice(0, 8)}`;
    const failure = await forTenant({ orgId: "org-writer", tier: "shared" }, async (db) => {
      await db.query(
        `INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
         SELECT 'org-writer', $1, customer_id, current_date FROM sales.customers
         WHERE org_id = 'org-writer' LIMIT 1`,
        [orderNumber],
      );
      throw new Error("a later step failed");
    }).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);

    // Counted inside org-writer's own transaction: without a company set,
    // row-level security would show no rows at all and the check would pass
    // for the wrong reason.
    const left = await forTenant({ orgId: "org-writer", tier: "shared" }, (db) =>
      db.query("SELECT count(*)::int AS n FROM sales.orders WHERE org_id = 'org-writer' AND order_number = $1", [
        orderNumber,
      ]),
    );
    expect(left.rows[0].n).toBe(0);
  });
});
