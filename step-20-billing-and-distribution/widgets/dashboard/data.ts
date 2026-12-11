// What the dashboard does with a show_dashboard result: pure functions, so the
// tests can run them without a browser. Every figure shown is the server's own
// exact string; the only numbers made here are bar lengths.
import { barShares } from "../shared/bars";
import { formatMoney, plural, resultText } from "../shared/format";
import type { BarRow, Column } from "../shared/ui";

export const PERIODS = [
  ["last_30_days", "Last 30 days"],
  ["last_month", "Last month"],
  ["last_quarter", "Last quarter"],
  ["year_to_date", "This year"],
  ["last_12_months", "Last 12 months"],
  ["all_time", "All time"],
] as const;
export type PeriodKey = (typeof PERIODS)[number][0];

export interface Kpi {
  label: string;
  value: string;
  hint?: string;
  tone?: "up" | "down";
}

export interface Ready {
  kind: "ready";
  periodKey: PeriodKey;
  periodLabel: string;
  // The panels the model chose, in the library's fixed order.
  panels: string[];
  kpis: Kpi[] | null;
  trend: BarRow[] | null;
  customers: BarRow[] | null;
  products: BarRow[] | null;
  orders: { columns: Column[]; rows: Record<string, string>[] } | null;
  forecast: { note: string; rows: BarRow[] } | null | undefined;
  // Set while another period is being fetched, or after a switch that failed.
  switchingTo: PeriodKey | null;
  switchError: string | null;
}

export type View =
  | { kind: "loading" }
  | { kind: "no-host" }
  | { kind: "error"; message: string }
  | Ready;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);

function withShares(rows: { label: string; detail?: string; value: string; faded?: boolean }[]): BarRow[] {
  const shares = barShares(rows.map((r) => r.value));
  return rows.map((r, i) => ({ ...r, value: formatMoney(r.value), share: shares[i] ?? 0 }));
}

interface ResultLike {
  isError?: boolean;
  content?: ReadonlyArray<{ type: string; text?: string }>;
  structuredContent?: unknown;
}

export function viewFromResult(result: ResultLike): View {
  if (result.isError) return { kind: "error", message: resultText(result) || "The dashboard could not be loaded." };
  const data = obj(result.structuredContent);
  const period = obj(data.period);
  const key = PERIODS.find(([k]) => k === period.key)?.[0];
  if (!key || !Array.isArray(data.panels)) return { kind: "error", message: "The server's answer had no dashboard." };

  const kpiData = data.kpis === undefined ? null : obj(data.kpis);
  let kpis: Kpi[] | null = null;
  if (kpiData) {
    const current = obj(kpiData.current);
    const change = kpiData.revenueChangePercent;
    const previous = kpiData.previous ? obj(kpiData.previous) : null;
    const percent = typeof change === "string" ? change : null;
    kpis = [
      {
        label: "Revenue",
        value: formatMoney(str(current.revenue)),
        hint:
          percent !== null
            ? `${percent.startsWith("-") ? "" : "+"}${percent}% vs the period before`
            : kpiData.shortHistory === true
              ? "Not enough earlier history to compare"
              : previous
                ? "No sales in the period before"
                : undefined,
        tone: percent === null ? undefined : percent.startsWith("-") ? "down" : "up",
      },
      { label: "Orders", value: String(num(current.orders)) },
      { label: "Units sold", value: String(num(current.units)) },
      { label: "Average order", value: formatMoney(str(current.averageOrderValue)) },
    ];
  }

  const trend = data.trend === undefined ? null : withShares(list(obj(data.trend).months).map((m) => ({ label: str(m.month), value: str(m.revenue) })));
  const customers =
    data.topCustomers === undefined
      ? null
      : withShares(list(data.topCustomers).map((c) => ({ label: str(c.customer), detail: str(c.city), value: str(c.revenue) })));
  const products =
    data.topProducts === undefined
      ? null
      : withShares(
          list(data.topProducts).map((p) => ({ label: str(p.product), detail: plural(num(p.units), "unit"), value: str(p.revenue) })),
        );
  const orders =
    data.recentOrders === undefined
      ? null
      : {
          columns: [
            { key: "order", title: "Order" },
            { key: "date", title: "Date" },
            { key: "customer", title: "Customer" },
            { key: "total", title: "Total", align: "right" as const },
          ],
          rows: list(data.recentOrders).map((o) => ({
            order: str(o.orderNumber),
            date: str(o.date),
            customer: str(o.customer),
            total: formatMoney(str(o.total)),
          })),
        };

  let forecast: Ready["forecast"];
  if (data.forecast === undefined) forecast = undefined;
  else if (data.forecast === null) forecast = null;
  else {
    const f = obj(data.forecast);
    const basis = list(f.basis).map((m) => ({ label: str(m.month), value: str(m.revenue) }));
    const next = list(f.next).map((m) => ({ label: `${str(m.month)} (estimate)`, value: str(m.revenue), faded: true }));
    forecast = { note: str(f.method), rows: withShares([...basis, ...next]) };
  }

  return {
    kind: "ready",
    periodKey: key,
    periodLabel: str(period.label),
    panels: (data.panels as unknown[]).map(str),
    kpis,
    trend,
    customers,
    products,
    orders,
    forecast,
    switchingTo: null,
    switchError: null,
  };
}

// What to tell the model after the user changes the period (the model does
// not see the screen, only what the widget reports).
export function contextText(view: Ready): string {
  return `The user is looking at the sales dashboard for ${view.periodLabel} (period ${view.periodKey}), showing: ${view.panels.join(", ")}.`;
}
