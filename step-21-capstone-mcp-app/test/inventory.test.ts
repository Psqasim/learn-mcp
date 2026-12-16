// The inventory tools against the real Neon test database, through the real MCP
// handler. Company org-writer is where the tests change things; org-a is only
// read, so its counts stay the same for every other file.
import { describe, expect, it } from "vitest";
import { call, callOnce, callTool, MEMBER_OF_A, signedInAs, USER_A, USER_B, WRITER } from "./mcp-client";

const asA = signedInAs(USER_A);
const asStaffA = signedInAs(MEMBER_OF_A);
const asWriter = signedInAs(WRITER);
// A manager of the writer company, for the manager-only tools.
const asWriterManager = signedInAs({ ...WRITER, userId: "user-wm", role: "admin" });

const text = (result: any): string => result.content?.[0]?.text ?? "";

describe("looking at stock", () => {
  it("lists the 12 demo products, lowest cover first, with on hand worked out from the movements", async () => {
    const result = await callTool(asA, "get_stock_levels", { limit: 50 });
    const levels = result.structuredContent.levels;
    expect(levels).toHaveLength(12);
    const rice = levels.find((l: any) => l.sku === "GR-001");
    // 25 in stock, 40 is the reorder point.
    expect(rice).toMatchObject({ onHand: 25, reorderPoint: 40, low: true, onOrder: 0 });
    // Lowest cover first: the first rows are the low ones.
    expect(levels[0].low).toBe(true);
    expect(levels.at(-1).low).toBe(false);
  });

  it("the low-stock filter returns only low products, and a category and supplier narrow it", async () => {
    const low = await callTool(asA, "get_stock_levels", { lowOnly: true, limit: 50 });
    expect(low.structuredContent.levels.length).toBeGreaterThan(0);
    expect(low.structuredContent.levels.every((l: any) => l.low)).toBe(true);
    const beverages = await callTool(asA, "get_stock_levels", { category: "beverages" });
    expect(beverages.structuredContent.levels.map((l: any) => l.sku).sort()).toEqual(["BV-001", "BV-002"]);
    const cleanco = await callTool(asA, "get_stock_levels", { supplier: "CleanCo Supplies", limit: 50 });
    expect(cleanco.structuredContent.levels.every((l: any) => l.supplier === "CleanCo Supplies")).toBe(true);
  });

  it("pages: the first page says more is available, the next page continues", async () => {
    const first = await callTool(asA, "get_stock_levels", { limit: 5 });
    expect(first.structuredContent).toMatchObject({ hasMore: true });
    const second = await callTool(asA, "get_stock_levels", { limit: 5, offset: 5 });
    const skus = [...first.structuredContent.levels, ...second.structuredContent.levels].map((l: any) => l.sku);
    expect(new Set(skus).size).toBe(10);
  });

  it("a search with LIKE characters matches them literally, not as a pattern", async () => {
    const result = await callTool(asA, "get_stock_levels", { search: "%" });
    expect(result.structuredContent.levels).toEqual([]);
  });

  it("get_product shows the rule and the latest movements, and an unknown SKU is a clear error", async () => {
    const result = await callTool(asA, "get_product", { sku: "gr-001" });
    expect(result.structuredContent.product).toMatchObject({ sku: "GR-001", onHand: 25, supplier: "Al-Noor Traders" });
    expect(result.structuredContent.product.movements.length).toBeGreaterThan(0);
    const missing = await callTool(asA, "get_product", { sku: "NOPE-1" });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain("get_stock_levels");
  });

  it("the dashboard adds up: 12 products, low and out-of-stock counts, open orders, best sellers", async () => {
    const result = await callTool(asA, "show_inventory_dashboard", {});
    const d = result.structuredContent;
    expect(d.products).toBe(12);
    expect(d.lowStock).toBeGreaterThan(0);
    expect(d.draftOrders.orders).toBe(1);
    expect(d.approvedOrders.orders).toBe(1);
    expect(d.topMovers.length).toBeGreaterThan(0);
    expect(d.topMovers[0].unitsSold).toBeGreaterThanOrEqual(d.topMovers.at(-1).unitsSold);
    // 300 sugar at 140 on hand 220... the value is the sum of on hand x cost.
    expect(Number(d.stockValue)).toBeGreaterThan(0);
  });

  it("suppliers come with their terms", async () => {
    const result = await callTool(asA, "list_suppliers", {});
    const names = result.structuredContent.suppliers.map((s: any) => s.name).sort();
    expect(names).toEqual(["Al-Noor Traders", "CleanCo Supplies", "Karachi Wholesale Foods"]);
    expect(JSON.stringify(result.structuredContent)).toContain("Net 30");
  });
});

describe("reorder suggestions", () => {
  it("group low products by supplier with each product's own reorder quantity, and skip what is already on order", async () => {
    const result = await callTool(asA, "suggest_reorders", {});
    const groups = result.structuredContent.groups;
    expect(groups.length).toBeGreaterThan(0);
    // org-a is on the Team plan, so the screen may offer the order button.
    expect(result.structuredContent.canCreateOrders).toBe(true);
    const all = groups.flatMap((g: any) => g.lines.map((l: any) => ({ ...l, supplier: g.supplier })));
    // GR-001 Basmati: 25 on hand, below its 40: suggest its rule's 100.
    expect(all.find((l: any) => l.sku === "GR-001")).toMatchObject({ suggestedQty: 100, supplier: "Al-Noor Traders" });
    // Sugar and oil are on the approved PO-DEMO-2, so they are not suggested again.
    expect(all.find((l: any) => l.sku === "GR-003")).toBeUndefined();
    expect(all.every((l: any) => l.onHand + l.onOrder <= l.reorderPoint)).toBe(true);
  });
});

describe("recording stock movements", () => {
  const onHand = async (sku: string) => (await callTool(asWriter, "get_product", { sku })).structuredContent.product.onHand;

  it("a sale takes stock out and a receipt puts it in, with before and after", async () => {
    const before = await onHand("GR-002");
    const sale = await callTool(asWriter, "record_stock_movement", { sku: "GR-002", kind: "sale", change: -6, reference: "counter" });
    expect(sale.structuredContent).toMatchObject({ before, after: before - 6 });
    const receipt = await callTool(asWriter, "record_stock_movement", { sku: "GR-002", kind: "receipt", change: 6, reference: "DN-1" });
    expect(receipt.structuredContent.after).toBe(before);
  });

  it("refuses a change that would take stock below zero, and records nothing", async () => {
    const before = await onHand("GR-003");
    const result = await callTool(asWriter, "record_stock_movement", { sku: "GR-003", kind: "sale", change: -(before + 1) });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("below zero");
    expect(await onHand("GR-003")).toBe(before);
  });

  it("refuses a sale with a positive number, a receipt with a negative one and a zero change", async () => {
    expect((await callTool(asWriter, "record_stock_movement", { sku: "GR-002", kind: "sale", change: 3 })).isError).toBe(true);
    expect((await callTool(asWriter, "record_stock_movement", { sku: "GR-002", kind: "receipt", change: -3 })).isError).toBe(true);
    expect((await callOnce(asWriter, "record_stock_movement", { sku: "GR-002", kind: "adjustment", change: 0 })).isError).toBe(true);
  });

  it("two sales at once can't take stock below zero (the product row is locked)", async () => {
    const before = await onHand("GR-004");
    const each = Math.ceil((before * 2) / 3);
    const results = await Promise.all(
      [1, 2].map(() => callOnce(asWriter, "record_stock_movement", { sku: "GR-004", kind: "sale", change: -each })),
    );
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(await onHand("GR-004")).toBe(before - each);
  });
});

describe("purchase orders", () => {
  const lines = [{ sku: "GR-001", quantity: 10 }, { sku: "GR-004", quantity: 5 }];
  const status = async (po: string) => (await callTool(asWriter, "get_purchase_order", { poNumber: po })).structuredContent.purchaseOrder.status;
  const onHand = async (sku: string) => (await callTool(asWriter, "get_product", { sku })).structuredContent.product.onHand;

  it("a draft is priced from the products' costs, and only a manager approves it", async () => {
    const draft = await callTool(asWriter, "create_purchase_order", { supplier: "Al-Noor Traders", lines, note: "weekly" });
    expect(draft.isError, text(draft)).toBeFalsy();
    const po = draft.structuredContent.purchaseOrder;
    expect(po.status).toBe("draft");
    // 10 x 1200.00 + 5 x 650.00
    expect(po.total).toBe("15250.00");
    expect(po.lines).toHaveLength(2);

    const staff = await callTool(asWriter, "approve_purchase_order", { poNumber: po.poNumber });
    expect(staff.isError).toBe(true);
    expect(text(staff)).toContain("403");

    const approved = await callTool(asWriterManager, "approve_purchase_order", { poNumber: po.poNumber });
    expect(approved.structuredContent.purchaseOrder.status).toBe("approved");
    // An approved order is "on order" now.
    const levels = (await callTool(asWriter, "get_stock_levels", { search: "GR-001" })).structuredContent.levels;
    expect(levels[0].onOrder).toBeGreaterThanOrEqual(10);
  });

  it("receiving an approved order adds every line to the stock, once", async () => {
    const draft = await callTool(asWriter, "create_purchase_order", { supplier: "Al-Noor Traders", lines: [{ sku: "BV-002", quantity: 12 }] });
    const po = draft.structuredContent.purchaseOrder.poNumber;
    const early = await callTool(asWriter, "receive_purchase_order", { poNumber: po });
    expect(early.isError).toBe(true); // a draft can't be received
    await callTool(asWriterManager, "approve_purchase_order", { poNumber: po });
    const before = await onHand("BV-002");
    const received = await callTool(asWriter, "receive_purchase_order", { poNumber: po });
    expect(received.structuredContent.purchaseOrder.status).toBe("received");
    expect(await onHand("BV-002")).toBe(before + 12);
    // A second receive, even at the same moment, can't add the stock again.
    const again = await callTool(asWriter, "receive_purchase_order", { poNumber: po });
    expect(again.isError).toBe(true);
    expect(await onHand("BV-002")).toBe(before + 12);
  });

  it("two people receiving at once add the stock once", async () => {
    const draft = await callTool(asWriter, "create_purchase_order", { supplier: "Al-Noor Traders", lines: [{ sku: "BV-002", quantity: 7 }] });
    const po = draft.structuredContent.purchaseOrder.poNumber;
    await callTool(asWriterManager, "approve_purchase_order", { poNumber: po });
    const before = await onHand("BV-002");
    const results = await Promise.all([1, 2].map(() => callOnce(asWriter, "receive_purchase_order", { poNumber: po })));
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(await onHand("BV-002")).toBe(before + 7);
  });

  it("cancelling stops an order; a cancelled one can't be approved", async () => {
    const draft = await callTool(asWriter, "create_purchase_order", { supplier: "CleanCo Supplies", lines: [{ sku: "HH-001", quantity: 3 }] });
    const po = draft.structuredContent.purchaseOrder.poNumber;
    expect((await callTool(asWriterManager, "cancel_purchase_order", { poNumber: po })).structuredContent.purchaseOrder.status).toBe("cancelled");
    expect(await status(po)).toBe("cancelled");
    const approve = await callTool(asWriterManager, "approve_purchase_order", { poNumber: po });
    expect(approve.isError).toBe(true);
    expect(text(approve)).toContain("cancelled");
  });

  it("refuses a product from another supplier, a repeated product, an unknown supplier and an unknown SKU", async () => {
    const wrongSupplier = await callTool(asWriter, "create_purchase_order", { supplier: "CleanCo Supplies", lines: [{ sku: "GR-001", quantity: 1 }] });
    expect(wrongSupplier.isError).toBe(true);
    expect(text(wrongSupplier)).toContain("Al-Noor Traders");
    expect((await callTool(asWriter, "create_purchase_order", { supplier: "Al-Noor Traders", lines: [{ sku: "GR-001", quantity: 1 }, { sku: "gr-001", quantity: 2 }] })).isError).toBe(true);
    expect((await callTool(asWriter, "create_purchase_order", { supplier: "Nobody Ltd", lines: [{ sku: "GR-001", quantity: 1 }] })).isError).toBe(true);
    expect((await callTool(asWriter, "create_purchase_order", { supplier: "Al-Noor Traders", lines: [{ sku: "NOPE", quantity: 1 }] })).isError).toBe(true);
  });

  it("refuses bad quantities and an empty order before anything runs", async () => {
    for (const quantity of [0, -4, 1.5, 2_000_000]) {
      const result = await callOnce(asWriter, "create_purchase_order", { supplier: "Al-Noor Traders", lines: [{ sku: "GR-001", quantity }] });
      expect(result.isError, String(quantity)).toBe(true);
    }
    expect((await callOnce(asWriter, "create_purchase_order", { supplier: "Al-Noor Traders", lines: [] })).isError).toBe(true);
  });

  it("lists orders newest first, optionally by status", async () => {
    const all = await callTool(asA, "list_purchase_orders", {});
    expect(all.structuredContent.orders.map((o: any) => o.poNumber).sort()).toEqual(["PO-DEMO-1", "PO-DEMO-2", "PO-DEMO-3", "PO-DEMO-4"]);
    const drafts = await callTool(asA, "list_purchase_orders", { status: "draft" });
    expect(drafts.structuredContent.orders.map((o: any) => o.poNumber)).toEqual(["PO-DEMO-3"]);
  });
});

describe("reorder rules", () => {
  it("a manager changes a rule (asked first), and staff get 403", async () => {
    const staff = await callTool(signedInAs({ ...WRITER, userId: "user-ws" }), "update_product_rules", { sku: "HH-003", reorderPoint: 55 });
    expect(staff.isError).toBe(true);
    expect(text(staff)).toContain("403");
    const changed = await callTool(asWriterManager, "update_product_rules", { sku: "HH-003", reorderPoint: 55, reorderQty: 90 });
    expect(changed.structuredContent).toMatchObject({ sku: "HH-003", reorderPoint: 55, reorderQty: 90 });
    expect((await callOnce(asWriterManager, "update_product_rules", { sku: "HH-003" })).isError).toBe(true);
  });

  it("the company's low-stock percentage changes what counts as low", async () => {
    const before = (await callTool(asWriterManager, "get_stock_levels", { lowOnly: true, limit: 50 })).structuredContent.levels.length;
    await callTool(asWriterManager, "update_company_settings", { lowStockPercent: 300 });
    const after = (await callTool(asWriterManager, "get_stock_levels", { lowOnly: true, limit: 50 })).structuredContent.levels.length;
    expect(after).toBeGreaterThan(before);
    await callTool(asWriterManager, "update_company_settings", { lowStockPercent: 100 });
  });
});

describe("reference data and prompts (the resources-and-prompts extra)", () => {
  it("lists the two resources and two prompts, and reads the catalog and terms for the caller's company", async () => {
    const resources = (await call(asA, "resources/list", {})).result.resources.map((r: any) => r.uri);
    expect(resources).toEqual(expect.arrayContaining(["inventory://catalog", "inventory://supplier-terms"]));
    const prompts = (await call(asA, "prompts/list", {})).result.prompts.map((p: any) => p.name);
    expect(prompts).toEqual(expect.arrayContaining(["weekly_stock_check", "supplier_review"]));

    const catalog = JSON.parse((await call(asA, "resources/read", { uri: "inventory://catalog" })).result.contents[0].text);
    expect(catalog).toHaveLength(12);
    expect(catalog[0]).toHaveProperty("reorderQty");
    const terms = (await call(asA, "resources/read", { uri: "inventory://supplier-terms" })).result.contents[0].text;
    expect(terms).toContain("Al-Noor Traders");
    expect(terms).toContain("Net 30");
  });

  it("the weekly stock check prompt tells the model which tools to use and not to approve anything", async () => {
    const result = await call(asA, "prompts/get", { name: "weekly_stock_check", arguments: { supplier: "Al-Noor Traders" } });
    const message = result.result.messages[0].content.text;
    expect(message).toContain("show_inventory_dashboard");
    expect(message).toContain("suggest_reorders");
    expect(message).toContain("Al-Noor Traders");
    expect(message).toContain("Do not approve anything");
  });

  it("reading a resource that doesn't exist is an error, not another company's data", async () => {
    const result = await call(asA, "resources/read", { uri: "inventory://catalog/org-b" });
    expect(result.error).toBeDefined();
  });
});

describe("company B has its own world", () => {
  it("B's dashboard counts B's one extra product, and A's does not", async () => {
    const b = await callTool(signedInAs(USER_B), "show_inventory_dashboard", {});
    expect(b.structuredContent.products).toBe(13);
    const staffA = await callTool(asStaffA, "show_inventory_dashboard", {});
    expect(staffA.structuredContent.products).toBe(12);
  });
});
