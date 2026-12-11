// The orders table screen: how the server offers it (against the real Neon
// test database, through the real MCP handler) and what the widget does with
// a result (its pure parts, plus one render of the component).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrdersTable } from "../widgets/orders-table/OrdersTable";
import { appendPage, MAX_ROWS_SHOWN, toOrderRow, viewFromResult, type View } from "../widgets/orders-table/data";
import { formatMoney, plural } from "../widgets/shared/format";
import { call, callTool, signedInAs, USER_A, USER_B } from "./mcp-client";

const asA = signedInAs(USER_A);
const asB = signedInAs(USER_B);

const ORDERS_URI = "ui://stockroom/orders-table.html";
const CHART_URI = "ui://stockroom/sales-chart.html";
const FORM_URI = "ui://stockroom/order-form-3.html";
const DASHBOARD_URI = "ui://stockroom/dashboard.html";
const APP_MIME = "text/html;profile=mcp-app";
// The page is one file with React and the MCP client inside; this is the most
// we accept before it becomes slow to send in a conversation.
const MAX_WIDGET_BYTES = 1_000_000;

describe("the server offers the orders table as a screen", () => {
  it("exactly five tools open a screen, each its own, and the form's helper is app-only", async () => {
    type Tool = { name: string; _meta?: { ui?: { resourceUri?: string; visibility?: string[] } } };
    const tools = (await call(asA, "tools/list", {})).result.tools as Tool[];
    const uri = (name: string) => tools.find((t) => t.name === name)?._meta?.ui?.resourceUri;
    expect(uri("list_orders")).toBe(ORDERS_URI);
    expect(uri("get_sales_summary")).toBe(CHART_URI);
    expect(uri("show_order_form")).toBe(FORM_URI);
    expect(uri("show_dashboard")).toBe(DASHBOARD_URI);
    expect(uri("generate_sales_report")).toBe("ui://stockroom/task-status.html");
    // The helper the form calls is hidden from the model; the others are not.
    expect(tools.find((t) => t.name === "get_order_form_options")!._meta!.ui!.visibility).toEqual(["app"]);
    for (const name of ["list_orders", "get_sales_summary", "show_order_form", "show_dashboard"]) {
      expect(tools.find((t) => t.name === name)!._meta!.ui!.visibility).toBeUndefined();
    }
  });

  it.each([ORDERS_URI, CHART_URI, FORM_URI, DASHBOARD_URI, "ui://stockroom/task-status.html", "ui://stockroom/plan-status.html"])("lists %s as an app resource", async (uri) => {
    const resources = (await call(asA, "resources/list", {})).result.resources as { uri: string; mimeType?: string }[];
    expect(resources.find((r) => r.uri === uri)?.mimeType).toBe(APP_MIME);
  });

  it.each([ORDERS_URI, CHART_URI, FORM_URI, DASHBOARD_URI, "ui://stockroom/task-status.html", "ui://stockroom/plan-status.html"])("reads %s: one self-contained page, under the size cap", async (uri) => {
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

  it.each([ORDERS_URI, CHART_URI, FORM_URI, DASHBOARD_URI, "ui://stockroom/task-status.html", "ui://stockroom/plan-status.html"])("serves %s the same to every company: the frame holds no company data", async (uri) => {
    const a = (await call(asA, "resources/read", { uri })).result.contents[0].text;
    const b = (await call(asB, "resources/read", { uri })).result.contents[0].text;
    expect(a).toBe(b);
    expect(a).not.toContain("Zeta Only-B Store");
  });
});

// Tool descriptions are prompts: they are how the model chooses between the
// table, the chart and the form, and what it should not repeat. These tests
// can't show that a model obeys them (that is tried by hand in Claude and
// ChatGPT), only that each description says what it must and stays short.
describe("the tool descriptions steer the model to the right screen", () => {
  const MAX_DESCRIPTION_CHARS = 1200;
  const describeTools = async () => {
    const tools = (await call(asA, "tools/list", {})).result.tools as { name: string; description: string }[];
    return (name: string) => tools.find((t) => t.name === name)!.description;
  };

  it("each screen tool says when to use it, which screen it opens, and what not to repeat", async () => {
    const description = await describeTools();
    expect(description("list_orders")).toMatch(/see or browse individual orders/);
    expect(description("list_orders")).toMatch(/orders table/);
    expect(description("list_orders")).toMatch(/do not copy the table/);

    expect(description("get_sales_summary")).toMatch(/how sales are doing/);
    expect(description("get_sales_summary")).toMatch(/bar chart/);
    expect(description("get_sales_summary")).toMatch(/do not redraw the chart/);

    expect(description("show_order_form")).toMatch(/record, create or add an order/);
    expect(description("show_order_form")).toMatch(/do not first ask the user/);
    expect(description("show_order_form")).toMatch(/prefill/);
    expect(description("show_order_form")).toMatch(/Saves nothing by itself/);
  });

  it("points each tool at its neighbour, so the three requests can't be mixed up", async () => {
    const description = await describeTools();
    expect(description("list_orders")).toContain("get_sales_summary");
    expect(description("get_sales_summary")).toContain("list_orders");
    expect(description("create_order")).toContain("show_order_form");
  });

  it("keeps the descriptions this step wrote or changed short, and every description free of company data", async () => {
    const tools = (await call(asA, "tools/list", {})).result.tools as { name: string; description: string }[];
    // The cap covers the tools this step touches; older tools keep the
    // descriptions they had (answer_business_question's is 1,230 characters).
    const touched = ["list_orders", "get_sales_summary", "show_order_form", "get_order_form_options", "create_order"];
    for (const tool of tools) {
      if (touched.includes(tool.name)) expect(tool.description.length, tool.name).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
      expect(tool.description, tool.name).not.toContain("Zeta Only-B Store");
    }
  });
});

describe("list_orders still answers clients that show no screens", () => {
  it("returns text and structured content", async () => {
    const result = await callTool(asA, "list_orders", { limit: 3 });
    expect(result.isError).toBeFalsy();
    expect(result.content[0].type).toBe("text");
    expect(result.content[0].text).toContain("matching order(s)");
    expect(result.structuredContent.orders).toHaveLength(3);
    expect(result.structuredContent.totals.orders).toBeGreaterThan(3);
  });

  it("each company's result holds only its own orders", async () => {
    const asCompanyB = await callTool(asB, "list_orders", { limit: 50 });
    const asCompanyA = await callTool(asA, "list_orders", { limit: 50 });
    expect(JSON.stringify(asCompanyA.structuredContent)).not.toContain("Zeta Only-B Store");
    expect(JSON.stringify(asCompanyB.structuredContent)).toContain("Zeta Only-B Store");
  });
});

describe("what the widget does with a result", () => {
  it("turns a list_orders result into rows and totals", async () => {
    const result = await callTool(asA, "list_orders", { limit: 5 });
    const view = viewFromResult(result);
    expect(view.kind).toBe("ready");
    if (view.kind !== "ready") return;
    expect(view.orders).toHaveLength(5);
    expect(view.orders[0]!.orderNumber).not.toBe("");
    expect(view.totals.orders).toBe(result.structuredContent.totals.orders);
    expect(view.nextCursor).toBe(result.structuredContent.nextCursor);
  });

  it("shows the server's words when nothing matches", async () => {
    const result = await callTool(asA, "list_orders", { customer: "Nobody Atall" });
    const view = viewFromResult(result);
    expect(view.kind).toBe("ready");
    if (view.kind !== "ready") return;
    expect(view.orders).toHaveLength(0);
    expect(view.emptyText).toContain("No orders match");
  });

  it("shows an error result's message, and an answer with no list as an error", () => {
    const failed = viewFromResult({ isError: true, content: [{ type: "text", text: "That cursor isn't valid." }] });
    expect(failed).toEqual({ kind: "error", message: "That cursor isn't valid." });
    expect(viewFromResult({ content: [], structuredContent: {} }).kind).toBe("error");
  });

  it("adds the next page below, never twice, and stops at the row cap", () => {
    const row = (n: number) => ({ order_number: `SO-${n}`, order_date: "2026-01-01", customer: "C", city: "X", lines: 1, units: 1, order_total: "1.00" });
    const page = (from: number, count: number, cursor: string | null): View =>
      viewFromResult({ structuredContent: { orders: Array.from({ length: count }, (_, i) => row(from + i)), nextCursor: cursor, totals: { orders: 500, revenue: "500.00" } } });
    const first = page(0, 150, "c1");
    if (first.kind !== "ready") throw new Error("expected ready");
    const second = appendPage(first, page(100, 150, "c2")); // 50 rows overlap
    expect(second.orders).toHaveLength(MAX_ROWS_SHOWN);
    expect(second.orders[0]!.orderNumber).toBe("SO-0");
    expect(new Set(second.orders.map((o) => o.orderNumber)).size).toBe(second.orders.length);
    // A failed page keeps the rows and says why.
    const failed = appendPage(first, { kind: "error", message: "boom" });
    expect(failed.orders).toHaveLength(150);
    expect(failed.moreError).toBe("boom");
  });

  it("reads a row with missing or odd fields without failing", () => {
    expect(toOrderRow(null)).toEqual({ orderNumber: "", orderDate: "", customer: "", city: "", lines: 0, units: 0, orderTotal: "" });
    expect(toOrderRow({ lines: "3", customer: 7 }).lines).toBe(3);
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

  it("says order or orders", () => {
    expect(plural(1, "order")).toBe("1 order");
    expect(plural(0, "order")).toBe("0 orders");
  });
});

describe("text from the database is shown as text", () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const view: View = {
    kind: "ready",
    orders: [{ orderNumber: "SO-1", orderDate: "2026-01-01", customer: hostile, city: "<script>x()</script>", lines: 1, units: 2, orderTotal: "9.50" }],
    totals: { orders: 1, revenue: "9.50" },
    nextCursor: null,
    loadingMore: false,
    moreError: null,
    emptyText: "",
  };

  it("escapes a hostile customer name and city", () => {
    const html = renderToStaticMarkup(createElement(OrdersTable, { view, onLoadMore: () => {}, onRetry: () => {} }));
    expect(html).toContain("&lt;img src=x onerror=");
    expect(html).toContain("&lt;script&gt;x()&lt;/script&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });

  it("no widget source writes HTML from a string", () => {
    // The Workers test runtime has no view of the disk, so the sources are
    // read at build time with Vite's ?raw import.
    const sources = import.meta.glob("../widgets/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<
      string,
      string
    >;
    expect(Object.keys(sources).length).toBeGreaterThan(3);
    for (const [file, source] of Object.entries(sources)) {
      expect(source, file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|document\.write|eval\(/);
    }
  });
});
