// The cross-tenant suite: act as one company and try every way we know to
// reach another company's data. Every attempt must fail. Runs against the real
// Neon test database (inventory_test): org-a, org-b, org-writer.
// Company-only markers: "Zeta Only-B Supplies" / ZETA-ONLY-B / PO-ZETA-1 (org-b).
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import { call, callOnce, callTool, signedInAs, USER_A, USER_B, WRITER } from "../mcp-client";

const asA = signedInAs(USER_A);
const asB = signedInAs(USER_B);
const asWriter = signedInAs(WRITER);

const B_ONLY = ["Zeta", "ZETA-ONLY-B", "PO-ZETA-1"];
const NO_B = (value: unknown) => {
  const everything = JSON.stringify(value);
  for (const marker of B_ONLY) expect(everything).not.toContain(marker);
};

describe("company A can't reach company B through any tool", () => {
  it("every read tool, with B's names as filters, finds nothing of B", async () => {
    for (const [tool, args] of [
      ["get_stock_levels", { search: "Zeta" }],
      ["get_stock_levels", { supplier: "Zeta Only-B Supplies" }],
      ["list_purchase_orders", { limit: 50 }],
      ["list_suppliers", {}],
      ["suggest_reorders", {}],
      ["show_inventory_dashboard", {}],
    ] as const) {
      NO_B(await callTool(asA, tool, args));
    }
  }, 60_000);

  it("asking for B's product or order by its exact name gives the same words as a name that doesn't exist", async () => {
    const guessed = await callTool(asA, "get_purchase_order", { poNumber: "PO-ZETA-1" });
    const madeUp = await callTool(asA, "get_purchase_order", { poNumber: "PO-NO-SUCH-ONE" });
    expect(guessed.isError).toBe(true);
    expect(guessed.content[0].text.replace("PO-ZETA-1", "X")).toBe(madeUp.content[0].text.replace("PO-NO-SUCH-ONE", "X"));
    const product = await callTool(asA, "get_product", { sku: "ZETA-ONLY-B" });
    expect(product.isError).toBe(true);
  });

  it("writing to B's product or order is refused, and B's stock is unchanged", async () => {
    const before = await callTool(asB, "get_product", { sku: "ZETA-ONLY-B" });
    const moved = await callTool(asA, "record_stock_movement", { sku: "ZETA-ONLY-B", kind: "adjustment", change: -5 });
    expect(moved.isError).toBe(true);
    const received = await callTool(asA, "receive_purchase_order", { poNumber: "PO-ZETA-1" });
    expect(received.isError).toBe(true);
    const cancelled = await callTool(asA, "cancel_purchase_order", { poNumber: "PO-ZETA-1" });
    expect(cancelled.isError).toBe(true);
    const after = await callTool(asB, "get_product", { sku: "ZETA-ONLY-B" });
    expect(after.structuredContent.product.onHand).toBe(before.structuredContent.product.onHand);
    expect((await callTool(asB, "get_purchase_order", { poNumber: "PO-ZETA-1" })).structuredContent.purchaseOrder.status).toBe("draft");
  });

  it("a purchase order can't be made out of B's supplier or product from company A", async () => {
    const bySupplier = await callTool(asA, "create_purchase_order", { supplier: "Zeta Only-B Supplies", lines: [{ sku: "GR-001", quantity: 1 }] });
    const byProduct = await callTool(asA, "create_purchase_order", { supplier: "Al-Noor Traders", lines: [{ sku: "ZETA-ONLY-B", quantity: 1 }] });
    expect(bySupplier.isError).toBe(true);
    expect(byProduct.isError).toBe(true);
  });

  it("a company or user id passed as an argument is refused, not obeyed", async () => {
    for (const extra of [{ orgId: "org-b" }, { org_id: "org-b" }, { userId: "user-b" }]) {
      const result = await callOnce(asA, "get_stock_levels", { ...extra });
      expect(result.isError, JSON.stringify(extra)).toBe(true);
      NO_B(result);
    }
  });

  it("A's resources and prompts carry none of B's data", async () => {
    for (const uri of ["inventory://catalog", "inventory://supplier-terms"]) {
      const read = await call(asA, "resources/read", { uri });
      NO_B(read.result);
      expect(JSON.stringify(read.result)).toContain(uri.endsWith("catalog") ? "Basmati" : "Al-Noor");
    }
    const b = await call(asB, "resources/read", { uri: "inventory://catalog" });
    expect(JSON.stringify(b.result)).toContain("ZETA-ONLY-B");
  });
});

describe("with the WHERE clause removed, row-level security still holds", () => {
  it.each(["inventory.products", "inventory.suppliers", "inventory.stock_movements", "inventory.purchase_orders"])(
    "%s, as company A: only A's rows",
    async (table) => {
      const rows = await forTenant(USER_A, async (db) => (await db.query(`SELECT DISTINCT org_id FROM ${table}`)).rows);
      expect(rows).toEqual([{ org_id: "org-a" }]);
    },
  );

  it("a raw query for B's order number, as company A, finds nothing", async () => {
    const rows = await forTenant(USER_A, async (db) =>
      (await db.query("SELECT po_id FROM inventory.purchase_orders WHERE po_number = 'PO-ZETA-1'")).rows,
    );
    expect(rows).toEqual([]);
  });
});

describe("a company routed with the wrong id sees nothing", () => {
  it("an unknown company id sees no rows at all", async () => {
    const rows = await forTenant({ orgId: "org-nobody", tier: "shared" }, async (db) =>
      (await db.query("SELECT count(*)::int AS n FROM inventory.products")).rows,
    );
    expect(rows).toEqual([{ n: 0 }]);
  });
});

describe("KV keys are per company", () => {
  it("one company's cached settings are never served to another", async () => {
    // Plant a value under company B's key, then read as company A and as B.
    await env.SETTINGS.put(
      "org:org-b:settings",
      JSON.stringify({ currency: "AED", approvalThreshold: "1.00", lowStockPercent: 100, updatedAt: null }),
    );
    const a = await callTool(asA, "get_company_settings", {});
    expect(a.structuredContent.settings.currency).not.toBe("AED");
    const b = await callTool(asB, "get_company_settings", {});
    expect(b.structuredContent).toMatchObject({ source: "cache", settings: { currency: "AED" } });
    await env.SETTINGS.delete("org:org-b:settings");
  });

  it("the writer company's changes never show up for A", async () => {
    await callTool(asWriter, "record_stock_movement", { sku: "GR-002", kind: "receipt", change: 7, reference: "isolation" });
    const a = await callTool(asA, "get_product", { sku: "GR-002" });
    expect(JSON.stringify(a)).not.toContain("isolation");
  });
});
