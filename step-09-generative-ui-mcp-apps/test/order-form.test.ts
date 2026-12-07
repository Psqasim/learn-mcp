// The sales chart and the order form: the server's side against the real Neon
// test database (through the real MCP handler), and the widgets' own logic
// (pure functions, plus renders of the two components).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrderForm } from "../widgets/order-form/OrderForm";
import {
  addLine,
  estimateTotal,
  initialState,
  MAX_LINES,
  parseCreated,
  parseOptions,
  removeLine,
  validate,
  type FormState,
  type Options,
  type View as FormView,
} from "../widgets/order-form/form";
import { barShares, viewFromResult as chartFromResult, type View as ChartView } from "../widgets/sales-chart/data";
import { SalesChart } from "../widgets/sales-chart/SalesChart";
import { formatCents, parseCents } from "../widgets/shared/format";
import { call, callTool, EMPTY_COMPANY, signedInAs, USER_A, USER_B, WRITER } from "./mcp-client";

const asA = signedInAs(USER_A);
const asB = signedInAs(USER_B);
const asWriter = signedInAs(WRITER);
const asEmpty = signedInAs(EMPTY_COMPANY);

describe("get_sales_summary still answers clients that show no screens", () => {
  it("returns text and structured content, and each company sees only its own groups", async () => {
    const a = await callTool(asA, "get_sales_summary", { groupBy: "customer", limit: 50 });
    const b = await callTool(asB, "get_sales_summary", { groupBy: "customer", limit: 50 });
    expect(a.content[0].type).toBe("text");
    expect(a.structuredContent.groups.length).toBeGreaterThan(0);
    expect(JSON.stringify(a.structuredContent)).not.toContain("Zeta Only-B Store");
    expect(JSON.stringify(b.structuredContent)).toContain("Zeta Only-B Store");
  });
});

describe("the chart reads a real get_sales_summary result", () => {
  it("shows months oldest first, and products biggest first, with exact money strings", async () => {
    const months = chartFromResult(await callTool(asA, "get_sales_summary", { groupBy: "month", limit: 12 }));
    expect(months.kind).toBe("ready");
    if (months.kind !== "ready") return;
    const labels = months.groups.map((g) => g.label);
    expect(labels).toEqual([...labels].sort()); // YYYY-MM sorts as time
    expect(months.groups.every((g) => /^\d+\.\d{2}$/.test(g.revenue))).toBe(true);

    const products = chartFromResult(await callTool(asA, "get_sales_summary", { groupBy: "product", limit: 10 }));
    if (products.kind !== "ready") throw new Error("expected ready");
    expect(products.groups[0]!.share).toBe(1); // the biggest fills the bar
    const cents = products.groups.map((g) => parseCents(g.revenue)!);
    expect(cents).toEqual([...cents].sort((x, y) => (x < y ? 1 : x > y ? -1 : 0)));
  });

  it("shows the server's words when a company has no sales, and an error as an error", async () => {
    const view = chartFromResult(await callTool(asEmpty, "get_sales_summary", { groupBy: "month" }));
    expect(view.kind).toBe("ready");
    if (view.kind !== "ready") return;
    expect(view.groups).toHaveLength(0);
    expect(view.emptyText).toContain("no sales");
    expect(chartFromResult({ isError: true, content: [{ type: "text", text: "The date range is empty." }] })).toEqual({
      kind: "error",
      message: "The date range is empty.",
    });
    expect(chartFromResult({ structuredContent: { groupBy: "weekday", groups: [] } }).kind).toBe("error");
  });

  it("works out bar lengths from whole cents, not floats", () => {
    expect(barShares(["100.00", "50.00", "0.00"])).toEqual([1, 0.5, 0]);
    expect(barShares(["0.10", "0.20"])).toEqual([0.5, 1]); // floats: 0.1 + 0.2 trouble starts here
    expect(barShares(["0.00", "0.00"])).toEqual([0, 0]);
    expect(barShares(["not money", "5.00"])).toEqual([0, 1]);
    expect(barShares([])).toEqual([]);
  });
});

describe("show_order_form", () => {
  it("only opens the form: read-only, saves nothing, takes no company", async () => {
    const tools = (await call(asWriter, "tools/list", {})).result.tools as { name: string; annotations: Record<string, boolean> }[];
    expect(tools.find((t) => t.name === "show_order_form")!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    const before = (await callTool(asWriter, "list_orders", { limit: 1 })).structuredContent.totals.orders;
    const result = await callTool(asWriter, "show_order_form", { customer: "Bilal Traders", items: [{ product: "Sugar 1kg", quantity: 3 }] });
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain("Nothing is saved");
    expect(result.structuredContent.prefill).toEqual({ customer: "Bilal Traders", items: [{ product: "Sugar 1kg", quantity: 3 }] });
    expect((await callTool(asWriter, "list_orders", { limit: 1 })).structuredContent.totals.orders).toBe(before);

    const refused = await callTool(asWriter, "show_order_form", { org_id: "org-b" });
    expect(refused.isError ?? Boolean(refused.error)).toBe(true);
    const tooMany = await callTool(asWriter, "show_order_form", { items: Array.from({ length: 21 }, (_, i) => ({ product: `P${i}`, quantity: 1 })) });
    expect(tooMany.isError ?? Boolean(tooMany.error)).toBe(true);
  });
});

describe("get_order_form_options", () => {
  it("gives a company its own customers and products, with prices and today's date", async () => {
    const a = await callTool(asA, "get_order_form_options", {});
    expect(a.isError).toBeFalsy();
    const options = a.structuredContent;
    expect(options.customers.length).toBeGreaterThan(0);
    expect(options.products.length).toBeGreaterThan(0);
    expect(options.products.every((p: { listPrice: string }) => /^\d+\.\d{2}$/.test(p.listPrice))).toBe(true);
    expect(options.today).toBe(new Date().toISOString().slice(0, 10));
    expect(options.customers.find((c: { name: string }) => c.name === "Bilal Traders").ref).toBe("Bilal Traders");
  });

  it("never mixes companies: A's lists hold no B customer, and an empty company gets empty lists", async () => {
    const a = JSON.stringify((await callTool(asA, "get_order_form_options", {})).structuredContent);
    const b = JSON.stringify((await callTool(asB, "get_order_form_options", {})).structuredContent);
    expect(a).not.toContain("Zeta Only-B Store");
    expect(b).toContain("Zeta Only-B Store");
    const empty = (await callTool(asEmpty, "get_order_form_options", {})).structuredContent;
    expect(empty).toMatchObject({ customers: [], products: [], totalCustomers: 0, totalProducts: 0 });
  });

  it("takes no input, so no company can be asked for", async () => {
    const refused = await callTool(asA, "get_order_form_options", { org_id: "org-b" });
    expect(refused.isError ?? Boolean(refused.error)).toBe(true);
  });

  it("uses the email as the reference only when two customers share a name, and records the order with it", async () => {
    const { customers, products } = (await callTool(asWriter, "get_order_form_options", {})).structuredContent as Options;
    const twins = customers.filter((c) => c.name === "Twin Mart");
    expect(twins).toHaveLength(2);
    expect(twins.every((c) => c.ref !== "Twin Mart")).toBe(true);
    expect(new Set(twins.map((c) => c.ref)).size).toBe(2);
    // Everyone else keeps the plain name as the reference.
    expect(customers.filter((c) => c.name !== "Twin Mart").every((c) => c.ref === c.name)).toBe(true);

    // The form's own path: the chosen ref and product go to create_order.
    const product = products.find((p) => !p.ambiguous)!;
    const state: FormState = { customerRef: twins[0]!.ref, lines: [{ product: product.name, quantity: "2" }], date: "2026-12-02" };
    const { args, errors } = validate(state, { customers, products, totalCustomers: customers.length, totalProducts: products.length, today: "2026-12-05" });
    expect(errors).toEqual([]);
    const result = await callTool(asWriter, "create_order", { ...args! });
    expect(result.isError).toBeFalsy();
    const created = parseCreated(result)!;
    expect(created.customer).toBe("Twin Mart");
    // The server charged the list price the form showed, and the estimate matched.
    expect(created.lines[0]!.unitPrice).toBe(product.listPrice);
    expect(created.orderTotal).toBe(estimateTotal(state, { customers, products, totalCustomers: 0, totalProducts: 0, today: "" }).replace(/,/g, ""));
  });
});

const OPTIONS: Options = {
  customers: [
    { name: "Bilal Traders", city: "Lahore", ref: "Bilal Traders" },
    { name: "Twin Mart", city: "Quetta", ref: "a@twin.test" },
  ],
  products: [
    { name: "Sugar 1kg", listPrice: "160.00", ambiguous: false },
    { name: "Rice 5kg", listPrice: "1550.50", ambiguous: false },
    { name: "Soap", listPrice: "10.00", ambiguous: true },
  ],
  totalCustomers: 2,
  totalProducts: 3,
  today: "2026-12-05",
};
const GOOD: FormState = { customerRef: "Bilal Traders", lines: [{ product: "Sugar 1kg", quantity: "5" }], date: "2026-12-05" };

describe("the form checks itself before sending", () => {
  it("accepts a complete form and builds create_order's arguments", () => {
    expect(validate(GOOD, OPTIONS)).toEqual({
      errors: [],
      args: { customer: "Bilal Traders", items: [{ product: "Sugar 1kg", quantity: 5 }], orderDate: "2026-12-05" },
    });
  });

  it("names every problem", () => {
    const bad = (patch: Partial<FormState>) => validate({ ...GOOD, ...patch }, OPTIONS);
    expect(bad({ customerRef: "" }).errors).toEqual(["Choose a customer."]);
    expect(bad({ customerRef: "someone@else.test" }).errors).toEqual(["Choose a customer."]);
    expect(bad({ lines: [{ product: "", quantity: "1" }] }).errors[0]).toContain("choose a product");
    expect(bad({ lines: [{ product: "Soap", quantity: "1" }] }).errors[0]).toContain("more than one product");
    expect(bad({ lines: [{ product: "Sugar 1kg", quantity: "1" }, { product: "Sugar 1kg", quantity: "2" }] }).errors[0]).toContain("already on the order");
    for (const quantity of ["0", "10001", "-1"]) expect(bad({ lines: [{ product: "Sugar 1kg", quantity }] }).errors).toHaveLength(1);
    for (const quantity of ["1.5", "", "abc", "1e3"]) {
      expect(bad({ lines: [{ product: "Sugar 1kg", quantity }] }).errors[0]).toContain("whole number");
    }
    expect(bad({ date: "2026-12-06" }).errors[0]).toContain("after today");
    expect(bad({ date: "2026-02-30" }).errors).toEqual(["Enter the order date."]);
    expect(bad({ date: "" }).errors).toEqual(["Enter the order date."]);
    expect(bad({ customerRef: "", date: "" }).errors).toHaveLength(2);
  });

  it("adds the estimate in whole cents, skipping lines not filled in", () => {
    const state: FormState = {
      ...GOOD,
      lines: [
        { product: "Rice 5kg", quantity: "3" }, // 4651.50
        { product: "Sugar 1kg", quantity: "10" }, // 1600.00
        { product: "", quantity: "9" },
        { product: "Sugar 1kg", quantity: "x" },
      ],
    };
    expect(estimateTotal(state, OPTIONS)).toBe("6,251.50");
    expect(estimateTotal({ ...GOOD, lines: [{ product: "Rice 5kg", quantity: "10000" }] }, OPTIONS)).toBe("15,505,000.00");
    expect(formatCents(parseCents("0.07")!)).toBe("0.07");
    expect(parseCents("1.234")).toBeNull();
  });

  it("uses a prefill only where it matches, and says what it left out", () => {
    const { state, notes } = initialState(OPTIONS, {
      customer: "bilal TRADERS",
      items: [
        { product: "sugar 1KG", quantity: 7 },
        { product: "Sugar 1kg", quantity: 9 }, // repeated: the first one stays
        { product: "Gold bars", quantity: 1 },
        { product: "Soap", quantity: 1 }, // shared name: not offered
      ],
    });
    expect(state.customerRef).toBe("Bilal Traders");
    expect(state.lines).toEqual([{ product: "Sugar 1kg", quantity: "7" }]);
    expect(state.date).toBe("2026-12-05");
    expect(notes).toHaveLength(2);
    const unknownCustomer = initialState(OPTIONS, { customer: "Nobody", items: [] });
    expect(unknownCustomer.state.customerRef).toBe("");
    expect(unknownCustomer.state.lines).toHaveLength(1); // one empty line to start
    expect(unknownCustomer.notes[0]).toContain("isn't in your list");
  });

  it("never chooses between customers who share a name", () => {
    const twins = (refs: string[]): Options => ({
      ...OPTIONS,
      customers: refs.map((ref, i) => ({ name: "Twin Mart", city: `City ${i}`, ref })),
    });
    const choose = (options: Options, customer: string) => initialState(options, { customer, items: [] });
    // With emails, without emails, and with only one twin inside the list's cap.
    for (const refs of [["a@twin.test", "b@twin.test"], ["Twin Mart", "Twin Mart"], ["a@twin.test"]]) {
      const { state, notes } = choose(twins(refs), "twin mart");
      expect(state.customerRef).toBe("");
      expect(notes[0]).toContain("More than one customer");
    }
    // The email says which one is meant.
    expect(choose(twins(["a@twin.test", "b@twin.test"]), "B@twin.test").state.customerRef).toBe("b@twin.test");
  });

  it("locks the form while saving and when it isn't known whether the order was saved", () => {
    const button = (submit: "idle" | "saving" | "unsure") => {
      const view: FormView = { kind: "form", options: OPTIONS, state: GOOD, notes: [], submit, message: null };
      const html = renderToStaticMarkup(createElement(OrderForm, { view, onChange: () => {}, onSubmit: () => {}, onRetry: () => {} }));
      return html.match(/<button type="submit"[^>]*>/)![0];
    };
    expect(button("idle")).not.toContain("disabled");
    expect(button("saving")).toContain("disabled");
    expect(button("unsure")).toContain("disabled");
  });

  it("keeps between 1 and 20 lines", () => {
    let state = GOOD;
    for (let i = 0; i < 30; i++) state = addLine(state);
    expect(state.lines).toHaveLength(MAX_LINES);
    expect(removeLine({ ...GOOD }, 0).lines).toHaveLength(1); // the last line becomes an empty one
  });

  it("reads the server's answers, and an error or odd answer as an error", () => {
    expect(parseOptions({ isError: true, content: [{ type: "text", text: "Database down." }] })).toEqual({ error: "Database down." });
    expect("error" in parseOptions({ structuredContent: {} })).toBe(true);
    expect(parseCreated({ isError: true, content: [] })).toBeNull();
    expect(parseCreated({ structuredContent: { nothing: true } })).toBeNull();
  });
});

describe("text from the database is shown as text", () => {
  const hostile = '<img src=x onerror="alert(1)">';
  const render = (element: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(element);

  it("escapes hostile names in the form's lists and in the saved order", () => {
    const options: Options = {
      ...OPTIONS,
      customers: [{ name: hostile, city: "<script>x()</script>", ref: hostile }],
      products: [{ name: hostile, listPrice: "1.00", ambiguous: false }],
    };
    const form: FormView = {
      kind: "form",
      options,
      state: { customerRef: hostile, lines: [{ product: hostile, quantity: "1" }], date: "2026-12-05" },
      notes: [`The product "${hostile}" isn't in your list.`],
      submit: "idle",
      message: hostile,
    };
    const html = render(createElement(OrderForm, { view: form, onChange: () => {}, onSubmit: () => {}, onRetry: () => {} }));
    expect(html).toContain("&lt;img src=x onerror=");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");

    const saved: FormView = {
      kind: "saved",
      created: { orderNumber: hostile, orderDate: "2026-12-05", customer: hostile, city: hostile, orderTotal: "1.00", lines: [{ product: hostile, quantity: 1, unitPrice: "1.00", lineTotal: "1.00" }] },
    };
    const savedHtml = render(createElement(OrderForm, { view: saved, onChange: () => {}, onSubmit: () => {}, onRetry: () => {} }));
    expect(savedHtml).not.toContain("<img");
  });

  it("escapes hostile labels on the chart", () => {
    const view: ChartView = {
      kind: "ready",
      groupBy: "customer",
      groups: [{ label: hostile, detail: "<script>x()</script>", orders: 1, units: 1, revenue: "5.00", share: 1 }],
      totalGroups: 1,
      switchingTo: null,
      emptyText: "",
      switchError: hostile,
    };
    const html = render(createElement(SalesChart, { view, onGroupBy: () => {}, onRetry: () => {} }));
    expect(html).toContain("&lt;img src=x onerror=");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
  });
});
