// show_dashboard: one screen put together from approved panels (step 19).
//
// The model does not draw anything. It picks a period and a list of panels
// from the fixed lists below; this file reads the numbers, for the verified
// company only, and the widget draws them. A panel name that is not in
// DASHBOARD_PANELS is refused by the tool's schema before any query runs.
//
// Same rules as orders.ts and sales.ts: every statement is fixed text that
// filters on `org_id = $1` (the company from the verified identity, never an
// input), joins on org_id, and takes optional filters as NULL.
//
// Money is summed by the database and stays an exact decimal string; the few
// calculations done here (a percentage change, a three-month average) run on
// whole cents in BigInt, so no float decides a figure on the screen.
import type { Client } from "pg";
import { listOrders, ORDER_SQL, salesSummary } from "./orders";
import { LINE_TOTAL, type Row } from "./sales";

export const DASHBOARD_PANELS = ["kpis", "trend", "top_customers", "top_products", "recent_orders", "forecast"] as const;
export type DashboardPanel = (typeof DASHBOARD_PANELS)[number];

export const DASHBOARD_PERIODS = [
  "last_30_days",
  "last_month",
  "last_quarter",
  "year_to_date",
  "last_12_months",
  "all_time",
] as const;
export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];

export const DASHBOARD_SQL = {
  // The headline numbers of one range ($2 to $3, either may be NULL).
  totals: `
    SELECT count(DISTINCT o.order_id)::int AS orders,
           coalesce(sum(i.quantity), 0)::int AS units,
           coalesce(sum(${LINE_TOTAL}), 0)::numeric(12,2) AS revenue,
           coalesce(round(sum(${LINE_TOTAL}) / nullif(count(DISTINCT o.order_id), 0), 2), 0)::numeric(12,2)
             AS average_order_value
    FROM sales.orders AS o
    JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)`,
  // How far back the company's sales go, to know if a comparison is fair.
  firstOrder: `SELECT to_char(min(order_date), 'YYYY-MM-DD') AS day FROM sales.orders WHERE org_id = $1`,
} as const;

// ---------------------------------------------------------------------------
// Periods. "Today" is passed in, so a test can fix it; the server passes the
// real UTC date. All arithmetic is on UTC calendar dates.

export interface Period {
  key: DashboardPeriod;
  label: string;
  from: string | null;
  to: string | null;
  // The range of the same length just before, for "against the period before".
  previousFrom: string | null;
  previousTo: string | null;
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}
function utc(year: number, monthIndex: number, day: number): Date {
  return new Date(Date.UTC(year, monthIndex, day));
}
function addDays(date: Date, days: number): Date {
  return utc(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days);
}
function parse(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

export function resolvePeriod(key: DashboardPeriod, today: string): Period {
  const now = parse(today);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  switch (key) {
    case "last_30_days": {
      const from = addDays(now, -29);
      return {
        key,
        label: "Last 30 days",
        from: iso(from),
        to: today,
        previousFrom: iso(addDays(from, -30)),
        previousTo: iso(addDays(from, -1)),
      };
    }
    case "last_month": {
      const from = utc(year, month - 1, 1);
      const to = utc(year, month, 0);
      return {
        key,
        label: `${iso(from).slice(0, 7)}`,
        from: iso(from),
        to: iso(to),
        previousFrom: iso(utc(year, month - 2, 1)),
        previousTo: iso(utc(year, month - 1, 0)),
      };
    }
    case "last_quarter": {
      const startOfThisQuarter = Math.floor(month / 3) * 3;
      const from = utc(year, startOfThisQuarter - 3, 1);
      const to = utc(year, startOfThisQuarter, 0);
      const quarter = Math.floor(from.getUTCMonth() / 3) + 1;
      return {
        key,
        label: `Q${quarter} ${from.getUTCFullYear()}`,
        from: iso(from),
        to: iso(to),
        previousFrom: iso(utc(year, startOfThisQuarter - 6, 1)),
        previousTo: iso(utc(year, startOfThisQuarter - 3, 0)),
      };
    }
    case "year_to_date": {
      return {
        key,
        label: `${year} so far`,
        from: iso(utc(year, 0, 1)),
        to: today,
        previousFrom: iso(utc(year - 1, 0, 1)),
        // The same calendar day a year earlier (29 February falls back to 28).
        previousTo: iso(utc(year - 1, month, Math.min(now.getUTCDate(), new Date(Date.UTC(year - 1, month + 1, 0)).getUTCDate()))),
      };
    }
    case "last_12_months": {
      const from = addDays(now, -364);
      return {
        key,
        label: "Last 12 months",
        from: iso(from),
        to: today,
        previousFrom: iso(addDays(from, -365)),
        previousTo: iso(addDays(from, -1)),
      };
    }
    case "all_time":
      return { key, label: "All time", from: null, to: null, previousFrom: null, previousTo: null };
  }
}

// ---------------------------------------------------------------------------
// Exact-money helpers (whole cents in BigInt).

function toCents(value: unknown): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(value ?? "").trim());
  if (!match) return 0n;
  const cents = BigInt(match[2]!) * 100n + BigInt((match[3] ?? "").padEnd(2, "0") || "0");
  return match[1] === "-" ? -cents : cents;
}
function fromCents(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  return `${negative ? "-" : ""}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}

// Percent change with one decimal, as a string ("12.5", "-3.0"); null when
// there is nothing to compare with (no earlier revenue).
export function percentChange(now: string, before: string): string | null {
  const a = toCents(now);
  const b = toCents(before);
  if (b <= 0n) return null;
  // Tenths of a percent, rounded half away from zero.
  const scaled = ((a - b) * 1000n * 2n + (a >= b ? b : -b)) / (b * 2n);
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  return `${negative ? "-" : ""}${abs / 10n}.${abs % 10n}`;
}

// ---------------------------------------------------------------------------
// The result.

export interface Totals {
  orders: number;
  units: number;
  revenue: string;
  averageOrderValue: string;
}

export interface Dashboard {
  period: Period;
  panels: DashboardPanel[];
  kpis?: {
    current: Totals;
    previous: Totals | null;
    revenueChangePercent: string | null;
    // True when the company's sales don't reach back over the period before.
    shortHistory: boolean;
  };
  trend?: { months: { month: string; orders: number; revenue: string }[] };
  topCustomers?: { customer: string; city: string; orders: number; revenue: string }[];
  topProducts?: { product: string; orders: number; units: number; revenue: string }[];
  recentOrders?: { orderNumber: string; date: string; customer: string; total: string }[];
  // An estimate, not a promise: see forecastFrom().
  forecast?: {
    method: string;
    basis: { month: string; revenue: string }[];
    next: { month: string; revenue: string }[];
  } | null;
}

const TOP_N = 5;

async function totalsFor(db: Client, orgId: string, from: string | null, to: string | null): Promise<Totals> {
  const row = (await db.query<Row>(DASHBOARD_SQL.totals, [orgId, from, to])).rows[0] ?? {};
  return {
    orders: Number(row.orders ?? 0),
    units: Number(row.units ?? 0),
    revenue: String(row.revenue ?? "0.00"),
    averageOrderValue: String(row.average_order_value ?? "0.00"),
  };
}

// A percentage against a stretch the company mostly didn't exist in is
// arithmetic, not information ("+2853%"). So compare only when the first order
// is no later than a week into the period before.
export function historyCovers(firstOrder: string | null, previousFrom: string): boolean {
  return firstOrder !== null && firstOrder <= iso(addDays(parse(previousFrom), 7));
}

function monthAfter(month: string, count: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const date = utc(y, m - 1 + count, 1);
  return iso(date).slice(0, 7);
}

// The estimate: the average revenue of the last three complete months, held
// flat for each month of the NEXT calendar quarter (the same meaning of
// "quarter" as the period last_quarter). Honest and simple; it needs at least two of the
// three months to have sales, otherwise there is nothing to base it on.
export function forecastFrom(
  basis: { month: string; revenue: string }[],
  today: string,
): NonNullable<Dashboard["forecast"]> | null {
  const withSales = basis.filter((m) => toCents(m.revenue) > 0n);
  if (withSales.length < 2) return null;
  const sum = basis.reduce((total, m) => total + toCents(m.revenue), 0n);
  const average = (sum * 2n + 3n) / 6n; // rounded average of three months, in cents
  const now = parse(today);
  const nextQuarter = iso(utc(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3 + 3, 1)).slice(0, 7);
  return {
    method:
      "Next calendar quarter: the average of the last three complete months, held flat. An estimate, not a promise.",
    basis,
    next: [0, 1, 2].map((n) => ({ month: monthAfter(nextQuarter, n), revenue: fromCents(average) })),
  };
}

export async function buildDashboard(
  db: Client,
  orgId: string,
  periodKey: DashboardPeriod,
  panels: DashboardPanel[],
  today: string,
): Promise<Dashboard> {
  const period = resolvePeriod(periodKey, today);
  const want = new Set(panels);
  const result: Dashboard = { period, panels: DASHBOARD_PANELS.filter((p) => want.has(p)) };
  const range = { from: period.from, to: period.to };

  if (want.has("kpis")) {
    const current = await totalsFor(db, orgId, period.from, period.to);
    let previous: Totals | null = null;
    let shortHistory = false;
    if (period.previousFrom && period.previousTo) {
      const first = (await db.query<{ day: string | null }>(DASHBOARD_SQL.firstOrder, [orgId])).rows[0]?.day ?? null;
      // The figures of the period before are real and answer "did we sell
      // more?", so they are always given; only the percentage is withheld.
      previous = await totalsFor(db, orgId, period.previousFrom, period.previousTo);
      shortHistory = !historyCovers(first, period.previousFrom);
    }
    result.kpis = {
      current,
      previous,
      revenueChangePercent: previous && !shortHistory ? percentChange(current.revenue, previous.revenue) : null,
      shortHistory,
    };
  }

  if (want.has("trend")) {
    // Newest first from the database; a chart over time reads oldest first.
    const { groups } = await salesSummary(db, orgId, "month", range, 24);
    result.trend = {
      months: groups
        .map((g) => ({ month: String(g.month), orders: Number(g.orders), revenue: String(g.revenue) }))
        .reverse(),
    };
  }

  if (want.has("top_customers")) {
    const { groups } = await salesSummary(db, orgId, "customer", range, TOP_N);
    result.topCustomers = groups.map((g) => ({
      customer: String(g.customer),
      city: String(g.city ?? ""),
      orders: Number(g.orders),
      revenue: String(g.revenue),
    }));
  }

  if (want.has("top_products")) {
    const { groups } = await salesSummary(db, orgId, "product", range, TOP_N);
    result.topProducts = groups.map((g) => ({
      product: String(g.product),
      orders: Number(g.orders),
      units: Number(g.units),
      revenue: String(g.revenue),
    }));
  }

  if (want.has("recent_orders")) {
    const page = await listOrders(db, orgId, { ...range, customer: null, product: null }, TOP_N, null);
    result.recentOrders = page.orders.map((o) => ({
      orderNumber: String(o.order_number),
      date: String(o.order_date),
      customer: String(o.customer),
      total: String(o.order_total),
    }));
  }

  if (want.has("forecast")) {
    // The three complete calendar months before this one, whatever the period.
    const now = parse(today);
    const from = iso(utc(now.getUTCFullYear(), now.getUTCMonth() - 3, 1));
    const to = iso(utc(now.getUTCFullYear(), now.getUTCMonth(), 0));
    const { groups } = await salesSummary(db, orgId, "month", { from, to }, 3);
    const known = new Map(groups.map((g) => [String(g.month), String(g.revenue)]));
    const basis = [3, 2, 1].map((back) => {
      const month = iso(utc(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).slice(0, 7);
      return { month, revenue: known.get(month) ?? "0.00" };
    });
    result.forecast = forecastFrom(basis, today);
  }

  return result;
}

// The same statements, for the test that checks every one filters on org_id.
export const DASHBOARD_STATEMENTS = [DASHBOARD_SQL.totals, ORDER_SQL.page] as const;

// The text a client without screens reads (and the model reads in every client).
export function dashboardText(d: Dashboard): string {
  const lines = [`Dashboard for ${d.period.label}${d.period.from ? ` (${d.period.from} to ${d.period.to})` : ""}.`];
  if (d.kpis) {
    const k = d.kpis;
    lines.push(
      `Revenue ${k.current.revenue} from ${k.current.orders} order(s), ${k.current.units} unit(s), average order ${k.current.averageOrderValue}.` +
        (!k.previous
          ? ""
          : k.shortHistory
            ? ` The period before recorded ${k.previous.revenue} from ${k.previous.orders} order(s), but there isn't enough earlier history to give a percentage.`
            : k.revenueChangePercent !== null
              ? ` Against the period before (${k.previous.revenue}): ${k.revenueChangePercent}%.`
              : ` The period before had no revenue (${k.previous.revenue}), so there is nothing to compare with.`),
    );
  }
  if (d.trend) {
    lines.push(
      d.trend.months.length === 0
        ? "Trend: no sales in this period."
        : `Trend by month: ${d.trend.months.map((m) => `${m.month} ${m.revenue}`).join(", ")}.`,
    );
  }
  if (d.topCustomers) {
    lines.push(
      d.topCustomers.length === 0
        ? "Top customers: none in this period."
        : `Top customers: ${d.topCustomers.map((c) => `${c.customer} ${c.revenue}`).join(", ")}.`,
    );
  }
  if (d.topProducts) {
    lines.push(
      d.topProducts.length === 0
        ? "Top products: none in this period."
        : `Top products: ${d.topProducts.map((p) => `${p.product} ${p.revenue}`).join(", ")}.`,
    );
  }
  if (d.recentOrders) {
    lines.push(
      d.recentOrders.length === 0
        ? "Recent orders: none in this period."
        : `Recent orders: ${d.recentOrders.map((o) => `${o.orderNumber} ${o.date} ${o.customer} ${o.total}`).join("; ")}.`,
    );
  }
  if (d.forecast !== undefined) {
    lines.push(
      d.forecast === null
        ? "Forecast: not enough recent sales (needs at least two of the last three complete months)."
        : `Forecast (estimate): ${d.forecast.next.map((m) => `${m.month} ${m.revenue}`).join(", ")}. ${d.forecast.method}`,
    );
  }
  return lines.join("\n");
}
