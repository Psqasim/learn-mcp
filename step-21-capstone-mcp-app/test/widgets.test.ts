// The screens: how the server offers them (against the real Neon test database,
// through the real MCP handler) and that what they show is shown as text.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formatMoney, plural } from "../widgets/shared/format";
import { DataTable } from "../widgets/shared/ui";
import { call, callTool, signedInAs, USER_A, USER_B } from "./mcp-client";

const asA = signedInAs(USER_A);
const asB = signedInAs(USER_B);

const APP_MIME = "text/html;profile=mcp-app";
const SCREENS: Record<string, string> = {
  get_stock_levels: "ui://stockroom/stock-table.html",
  suggest_reorders: "ui://stockroom/reorder-form.html",
  get_purchase_order: "ui://stockroom/po-card.html",
  show_inventory_dashboard: "ui://stockroom/inventory-dashboard.html",
  get_my_plan: "ui://stockroom/plan-status.html",
};
const URIS = Object.values(SCREENS);
// The page is one file with React and the MCP client inside; this is the most
// we accept before it becomes slow to send in a conversation.
const MAX_WIDGET_BYTES = 1_000_000;

describe("the server offers five screens", () => {
  it("each screen tool opens its own screen, and no other tool opens one", async () => {
    type Tool = { name: string; _meta?: { ui?: { resourceUri?: string } } };
    const tools = (await call(asA, "tools/list", {})).result.tools as Tool[];
    for (const tool of tools) expect(tool._meta?.ui?.resourceUri, tool.name).toBe(SCREENS[tool.name]);
    for (const name of Object.keys(SCREENS)) expect(tools.some((t) => t.name === name), name).toBe(true);
  });

  it.each(URIS)("lists %s as an app resource", async (uri) => {
    const resources = (await call(asA, "resources/list", {})).result.resources as { uri: string; mimeType?: string }[];
    expect(resources.find((r) => r.uri === uri)?.mimeType).toBe(APP_MIME);
  });

  it.each(URIS)("reads %s: one self-contained page, under the size cap", async (uri) => {
    const body = await call(asA, "resources/read", { uri });
    const content = body.result.contents[0] as { uri: string; mimeType: string; text: string };
    expect(content.uri).toBe(uri);
    expect(content.mimeType).toBe(APP_MIME);
    expect(content.text.startsWith("<!doctype html>")).toBe(true);
    expect(new TextEncoder().encode(content.text).length).toBeLessThan(MAX_WIDGET_BYTES);
    // Nothing is loaded from the network: no external script, stylesheet or image.
    expect(content.text).not.toMatch(/<script[^>]+src=["']?https?:/i);
    expect(content.text).not.toMatch(/<link[^>]+href=["']?https?:/i);
    expect(content.text).not.toMatch(/<img[^>]+src=["']?https?:/i);
  });

  it.each(URIS)("serves %s the same to every company: the frame holds no company data", async (uri) => {
    const a = (await call(asA, "resources/read", { uri })).result.contents[0].text;
    const b = (await call(asB, "resources/read", { uri })).result.contents[0].text;
    expect(a).toBe(b);
    expect(a).not.toContain("Zeta");
  });
});

describe("the screen tools still answer clients that show no screens", () => {
  it("return text and structured content, and each company's own rows", async () => {
    const a = await callTool(asA, "get_stock_levels", { limit: 50 });
    expect(a.content[0].text).toContain("Basmati Rice 5kg");
    expect(a.structuredContent.levels.length).toBe(12);
    const b = await callTool(asB, "get_stock_levels", { limit: 50 });
    expect(JSON.stringify(b)).toContain("ZETA-ONLY-B");
  });
});

describe("the tool descriptions steer the model", () => {
  it("each screen tool says that a screen shows the result, so the model doesn't repeat it", async () => {
    const tools = (await call(asA, "tools/list", {})).result.tools as { name: string; description: string }[];
    for (const name of ["get_stock_levels", "suggest_reorders", "get_purchase_order", "show_inventory_dashboard"]) {
      expect(tools.find((t) => t.name === name)!.description, name).toMatch(/screen shows/i);
    }
  });
});

describe("money and counts are shown exactly", () => {
  it("groups thousands without turning the text into a float", () => {
    expect(formatMoney("12345.5")).toBe("12,345.50");
    expect(formatMoney("0")).toBe("0.00");
    expect(formatMoney("1234567890123456.78")).toBe("1,234,567,890,123,456.78");
    expect(formatMoney("-1234.5")).toBe("-1,234.50");
    expect(formatMoney("n/a")).toBe("n/a");
  });

  it("says product or products", () => {
    expect(plural(1, "product")).toBe("1 product");
    expect(plural(0, "product")).toBe("0 products");
  });
});

describe("text from the database is shown as text", () => {
  it("escapes a hostile product name", () => {
    const html = renderToStaticMarkup(
      createElement(DataTable, { columns: [{ key: "name", title: "Product" }], rows: [{ name: '<img src=x onerror="alert(1)">' }, { name: "<script>x()</script>" }] }),
    );
    expect(html).toContain("&lt;img src=x onerror=");
    expect(html).toContain("&lt;script&gt;x()&lt;/script&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });

  it("no widget source writes HTML from a string", () => {
    // The Workers test runtime has no view of the disk, so the sources are
    // read at build time with Vite's ?raw import.
    const sources = import.meta.glob("../widgets/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThan(3);
    for (const [file, source] of Object.entries(sources)) {
      expect(source, file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|document\.write|eval\(/);
    }
  });
});
