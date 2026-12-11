// The sales dashboard (step 19): its dates and arithmetic as pure functions,
// the widget's parts, and the tool against the real Neon test branch. The test
// data: company A holds the demo company's orders (to 2026-11-27), company B
// the same plus "Zeta Only-B Store", a customer only B has, with a huge order
// on 2026-11-30. If Zeta ever shows on company A's dashboard, data has leaked.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DASHBOARD_PANELS,
  DASHBOARD_PERIODS,
  forecastFrom,
  historyCovers,
  percentChange,
  resolvePeriod,
} from "../src/dashboard";
import { Dashboard } from "../widgets/dashboard/Dashboard";
import { contextText, viewFromResult, type View } from "../widgets/dashboard/data";
import { call, callTool, EMPTY_COMPANY, signedInAs, USER_A, USER_B } from "./mcp-client";

const asA = signedInAs(USER_A);
const asB = signedInAs(USER_B);
const asEmpty = signedInAs(EMPTY_COMPANY);
const ONLY_B = "Zeta Only-B Store";

describe("periods are calendar ranges worked out from today", () => {
  const today = "2026-12-09";
  it("last quarter is the whole previous quarter, and the quarter before it is the comparison", () => {
    expect(resolvePeriod("last_quarter", today)).toMatchObject({
      label: "Q3 2026",
      from: "2026-07-01",
      to: "2026-09-30",
      previousFrom: "2026-04-01",
      previousTo: "2026-06-30",
    });
  });
  it("crosses a year end correctly", () => {
    expect(resolvePeriod("last_quarter", "2026-01-15")).toMatchObject({ from: "2025-10-01", to: "2025-12-31" });
    expect(resolvePeriod("last_month", "2026-01-15")).toMatchObject({
      from: "2025-12-01",
      to: "2025-12-31",
      previousFrom: "2025-11-01",
      previousTo: "2025-11-30",
    });
  });
  it("last month, the last 30 days, this year and the last 12 months", () => {
    expect(resolvePeriod("last_month", today)).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(resolvePeriod("last_30_days", today)).toMatchObject({
      from: "2026-11-10",
      to: today,
      previousFrom: "2026-10-11",
      previousTo: "2026-11-09",
    });
    expect(resolvePeriod("year_to_date", today)).toMatchObject({
      from: "2026-01-01",
      to: today,
      previousFrom: "2025-01-01",
      previousTo: "2025-12-09",
    });
    expect(resolvePeriod("last_12_months", today)).toMatchObject({ from: "2025-12-10", to: today });
  });
  it("all time has no range and nothing to compare with", () => {
    expect(resolvePeriod("all_time", today)).toMatchObject({ from: null, to: null, previousFrom: null, previousTo: null });
  });
  it("every period resolves for a leap day", () => {
    for (const key of DASHBOARD_PERIODS) expect(resolvePeriod(key, "2028-02-29").key).toBe(key);
  });
});

describe("the arithmetic runs on exact cents", () => {
  it("percent change to one decimal, rounded away from zero, and null with nothing before", () => {
    expect(percentChange("110.00", "100.00")).toBe("10.0");
    expect(percentChange("90.00", "100.00")).toBe("-10.0");
    expect(percentChange("100.05", "100.00")).toBe("0.1");
    expect(percentChange("1.00", "0.00")).toBeNull();
  });
  it("the forecast is the three-month average held flat, and needs two months of sales", () => {
    const basis = [
      { month: "2026-09", revenue: "100.00" },
      { month: "2026-10", revenue: "200.00" },
      { month: "2026-11", revenue: "300.00" },
    ];
    const forecast = forecastFrom(basis, "2026-12-09")!;
    expect(forecast.next).toEqual([
      { month: "2027-01", revenue: "200.00" },
      { month: "2027-02", revenue: "200.00" },
      { month: "2027-03", revenue: "200.00" },
    ]);
    // From the middle of a quarter it is still the next whole quarter.
    expect(forecastFrom(basis, "2027-02-20")!.next.map((m) => m.month)).toEqual(["2027-04", "2027-05", "2027-06"]);
    expect(forecast.method).toContain("estimate");
    expect(forecastFrom([{ month: "2026-09", revenue: "0.00" }, { month: "2026-10", revenue: "0.00" }, { month: "2026-11", revenue: "50.00" }], "2026-12-09")).toBeNull();
  });
});

describe("a comparison needs history to compare with", () => {
  it("only when the sales reach back to the start of the period before, give or take a week", () => {
    expect(historyCovers("2025-11-20", "2026-04-01")).toBe(true);
    expect(historyCovers("2026-04-08", "2026-04-01")).toBe(true);
    expect(historyCovers("2026-04-09", "2026-04-01")).toBe(false);
    expect(historyCovers("2025-11-20", "2024-12-10")).toBe(false);
    expect(historyCovers(null, "2026-04-01")).toBe(false);
  });
});

describe("the dashboard tool, against the real database", () => {
  it("shows the panels asked for and no others, with the same numbers in text and structure", async () => {
    const result = await callTool(asA, "show_dashboard", { period: "all_time", panels: ["kpis", "top_customers"] });
    expect(result.isError).toBeFalsy();
    const data = result.structuredContent;
    expect(data.panels).toEqual(["kpis", "top_customers"]);
    expect(data.trend).toBeUndefined();
    expect(data.recentOrders).toBeUndefined();
    expect(data.kpis.current.orders).toBe(148);
    expect(data.kpis.previous).toBeNull();
    expect(data.topCustomers).toHaveLength(5);
    expect(result.content[0].text).toContain(`Revenue ${data.kpis.current.revenue} from 148 order(s)`);
  });

  it("with no panels given, shows key numbers, the trend and the top customers", async () => {
    const result = await callTool(asA, "show_dashboard", { period: "all_time" });
    expect(result.structuredContent.panels).toEqual(["kpis", "trend", "top_customers"]);
  });

  it("gives no growth figure when the company has no history that far back", async () => {
    const result = await callTool(asEmpty, "show_dashboard", { period: "last_12_months", panels: ["kpis"] });
    expect(result.structuredContent.kpis).toMatchObject({ previous: { orders: 0 }, revenueChangePercent: null, shortHistory: true });
    expect(result.content[0].text).toContain("isn't enough earlier history");
  });

  it("still reports the period before when it is too thin for a percentage", async () => {
    const result = await callTool(asA, "show_dashboard", { period: "last_12_months", panels: ["kpis"] });
    const kpis = result.structuredContent.kpis;
    expect(kpis.shortHistory).toBe(true);
    expect(kpis.revenueChangePercent).toBeNull();
    expect(result.content[0].text).toContain(`The period before recorded ${kpis.previous.revenue}`);
  });

  it("every panel works, and the trend reads oldest first", async () => {
    const result = await callTool(asA, "show_dashboard", { period: "all_time", panels: [...DASHBOARD_PANELS] });
    const d = result.structuredContent;
    expect(d.panels).toEqual([...DASHBOARD_PANELS]);
    const months: string[] = d.trend.months.map((m: any) => m.month);
    expect(months).toEqual([...months].sort());
    expect(d.topProducts).toHaveLength(5);
    expect(d.recentOrders).toHaveLength(5);
    expect(d.recentOrders[0].date >= d.recentOrders[4].date).toBe(true);
    // The test data stops in November 2026, so a forecast made in a later month
    // may have too few recent months: either an estimate or an honest null.
    expect(d.forecast === null || d.forecast.next.length === 3).toBe(true);
  });

  it("refuses a panel, a period or an argument it does not know, including a company", async () => {
    for (const bad of [
      { period: "all_time", panels: ["margin"] },
      { period: "next_year" },
      { period: "all_time", orgId: "org-b" },
      { period: "all_time", panels: [] },
      {},
    ]) {
      const result = await callTool(asA, "show_dashboard", bad);
      expect(result.isError ?? Boolean(result.error), JSON.stringify(bad)).toBe(true);
    }
  });

  it("is a reading tool that opens the dashboard screen", async () => {
    const tool = (await call(asA, "tools/list", {})).result.tools.find((t: any) => t.name === "show_dashboard");
    expect(tool.annotations.readOnlyHint).toBe(true);
    expect(tool._meta.ui.resourceUri).toBe("ui://stockroom/dashboard.html");
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(["panels", "period"]);
  });

  it("an empty company gets zeros, empty panels and no forecast, not an error", async () => {
    const result = await callTool(asEmpty, "show_dashboard", { period: "all_time", panels: [...DASHBOARD_PANELS] });
    expect(result.isError).toBeFalsy();
    const d = result.structuredContent;
    expect(d.kpis.current).toMatchObject({ orders: 0, units: 0, revenue: "0.00" });
    expect(d.trend.months).toEqual([]);
    expect(d.topCustomers).toEqual([]);
    expect(d.recentOrders).toEqual([]);
    expect(d.forecast).toBeNull();
  });
});

describe("every panel is scoped to the caller's company", () => {
  const everything = [...DASHBOARD_PANELS];

  it("company A never sees company B's customer, in the text or in any panel", async () => {
    const result = await callTool(asA, "show_dashboard", { period: "all_time", panels: everything });
    expect(JSON.stringify(result)).not.toContain("Zeta");
  });

  it("company B sees its own customer, and the totals differ", async () => {
    const a = (await callTool(asA, "show_dashboard", { period: "all_time", panels: ["kpis", "top_customers"] })).structuredContent;
    const b = (await callTool(asB, "show_dashboard", { period: "all_time", panels: ["kpis", "top_customers"] })).structuredContent;
    expect(b.kpis.current.orders).toBe(a.kpis.current.orders + 1); // company B has one more order: Zeta's
    expect(b.topCustomers[0].customer).toBe(ONLY_B);
    expect(a.topCustomers.map((c: any) => c.customer)).not.toContain(ONLY_B);
  });

  it("a period does not widen what a company sees", async () => {
    for (const period of DASHBOARD_PERIODS) {
      const result = await callTool(asA, "show_dashboard", { period, panels: everything });
      expect(JSON.stringify(result), period).not.toContain("Zeta");
    }
  });
});

describe("the widget", () => {
  const sample = {
    structuredContent: {
      period: { key: "last_quarter", label: "Q3 2026", from: "2026-07-01", to: "2026-09-30", previousFrom: null, previousTo: null },
      panels: ["kpis", "top_customers", "recent_orders", "forecast"],
      kpis: {
        current: { orders: 3, units: 9, revenue: "12345.50", averageOrderValue: "4115.17" },
        previous: { orders: 2, units: 4, revenue: "10000.00", averageOrderValue: "5000.00" },
        revenueChangePercent: "23.5",
      },
      topCustomers: [{ customer: "<img src=x onerror=alert(1)>", city: "Karachi", orders: 2, revenue: "9000.00" }],
      recentOrders: [{ orderNumber: "SO-1", date: "2026-09-30", customer: "<b>Bold</b>", total: "100.00" }],
      forecast: null,
    },
  };

  it("turns a result into figures, with the server's exact money strings", () => {
    const view = viewFromResult(sample);
    expect(view.kind).toBe("ready");
    if (view.kind !== "ready") return;
    expect(view.kpis![0]).toMatchObject({ label: "Revenue", value: "12,345.50", hint: "+23.5% vs the period before", tone: "up" });
    expect(view.trend).toBeNull();
    expect(view.forecast).toBeNull();
    expect(contextText(view)).toContain("Q3 2026");
  });

  it("shows names as text, never as page code", () => {
    const view = viewFromResult(sample) as View;
    const html = renderToStaticMarkup(createElement(Dashboard, { view, onPeriod: () => {}, onRetry: () => {} }));
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;b&gt;Bold&lt;/b&gt;");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>Bold");
  });

  it("says what went wrong instead of drawing an empty screen", () => {
    expect(viewFromResult({ isError: true, content: [{ type: "text", text: "boom" }] })).toEqual({ kind: "error", message: "boom" });
    expect(viewFromResult({ structuredContent: {} }).kind).toBe("error");
  });
});
