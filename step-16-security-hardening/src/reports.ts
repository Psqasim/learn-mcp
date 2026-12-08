// The sales report: its SQL and the arithmetic. The Workflow
// (report-workflow.ts) decides when each piece runs.
//
// Money is added in whole cents, as integers, so totals are exact.
import type { Client } from "pg";

export const PAGE_SIZE = 200;
// 200 pages are 40,000 orders. Beyond that the report fails with a clear
// reason instead of running on.
export const MAX_PAGES = 200;
// How many products and customers a saved report keeps.
export const TOP_KEPT = 50;

export const REPORT_SQL = {
  insert: `INSERT INTO sales.reports (org_id, report_id, created_by, period_from, period_to, needs_confirmation)
    VALUES ($1, $2, $3, $4, $5, $6)`,
  // The run's own row, for the Workflow.
  find: `SELECT created_by, state, needs_confirmation, period_from::text AS period_from, period_to::text AS period_to
    FROM sales.reports WHERE org_id = $1 AND report_id = $2`,
  count: `SELECT count(*)::int AS orders FROM sales.orders
    WHERE org_id = $1 AND order_date BETWEEN $2::date AND $3::date`,
  // Orders recorded after the run began are left out, so the pages add up.
  newest: `SELECT coalesce(max(order_id), 0)::int AS order_id FROM sales.orders WHERE org_id = $1`,
  // One page of orders after (date, id), with their lines.
  page: `WITH page AS (
      SELECT order_id, order_date, customer_id FROM sales.orders
      WHERE org_id = $1 AND order_date <= $2::date AND order_id <= $3
        AND (order_date, order_id) > ($4::date, $5::int)
      ORDER BY order_date, order_id
      LIMIT $6
    )
    SELECT p.order_id, p.order_date::text AS order_date, c.customer_id, c.name AS customer,
           pr.product_id, pr.name AS product, i.quantity, (i.quantity * i.unit_price * 100)::bigint::text AS cents
    FROM page AS p
    JOIN sales.customers AS c ON c.org_id = $1 AND c.customer_id = p.customer_id
    LEFT JOIN sales.order_items AS i ON i.org_id = $1 AND i.order_id = p.order_id
    LEFT JOIN sales.products AS pr ON pr.org_id = $1 AND pr.product_id = i.product_id
    ORDER BY p.order_date, p.order_id`,
  step: `UPDATE sales.reports SET current_step = $3, updated_at = now() WHERE org_id = $1 AND report_id = $2 AND state = 'running'`,
  ask: `UPDATE sales.reports
    SET state = 'awaiting_confirmation', current_step = 'wait-for-confirmation', updated_at = now()
    WHERE org_id = $1 AND report_id = $2 AND state = 'running'`,
  resume: `UPDATE sales.reports SET state = 'running', updated_at = now()
    WHERE org_id = $1 AND report_id = $2 AND state = 'awaiting_confirmation'`,
  // Cancelling a task. Computed figures are never thrown away by it.
  cancel: `UPDATE sales.reports SET state = 'cancelled', reason = $3, updated_at = now()
    WHERE org_id = $1 AND report_id = $2 AND state IN ('running', 'awaiting_confirmation')`,
  save: `UPDATE sales.reports SET updated_at = now(), data = $3::jsonb, state = 'awaiting_approval', current_step = 'wait-for-approval'
    WHERE org_id = $1 AND report_id = $2 AND state = 'running'`,
  publish: `UPDATE sales.reports
    SET state = 'published', updated_at = now(), approved_by = $3, published_at = now(), current_step = 'publish-report'
    WHERE org_id = $1 AND report_id = $2 AND state = 'awaiting_approval'`,
  // Ends a run that is still open. A published report is never changed.
  end: `UPDATE sales.reports SET state = $3, reason = $4, updated_at = now()
    WHERE org_id = $1 AND report_id = $2 AND state IN ('running', 'awaiting_confirmation', 'awaiting_approval')`,
  // What a person may see: their own reports, every report if they are an
  // admin ($4), and any published one. $3 null means the newest.
  status: `SELECT report_id, created_by, state, current_step, reason, data, created_at, updated_at,
      period_from::text AS period_from, period_to::text AS period_to
    FROM sales.reports
    WHERE org_id = $1 AND (created_by = $2 OR $4::boolean OR state = 'published')
      AND ($3::uuid IS NULL OR report_id = $3::uuid)
    ORDER BY created_at DESC
    LIMIT 1`,
} as const;

export interface Sum {
  orders: number;
  units: number;
  cents: number;
}
export interface Named extends Sum {
  name: string;
}

// Plain objects only: a Workflow step's result is stored and replayed.
export interface Totals {
  orders: number;
  units: number;
  cents: number;
  months: Record<string, Sum>;
  products: Record<string, Named>;
  customers: Record<string, Named>;
}

export const emptyTotals = (): Totals => ({ orders: 0, units: 0, cents: 0, months: {}, products: {}, customers: {} });

export type Cursor = { date: string; orderId: number };

interface Line {
  order_id: number;
  order_date: string;
  customer_id: number;
  customer: string;
  product_id: number | null;
  product: string | null;
  quantity: number | null;
  cents: string | null;
}

function add(into: Sum, sum: Sum): void {
  into.orders += sum.orders;
  into.units += sum.units;
  into.cents += sum.cents;
}

const blank = (): Sum => ({ orders: 0, units: 0, cents: 0 });

// One page of orders, already added up. next is null on the last page.
export async function readPage(
  db: Client,
  orgId: string,
  to: string,
  newestOrderId: number,
  after: Cursor,
  limit: number = PAGE_SIZE,
): Promise<{ totals: Totals; next: Cursor | null }> {
  // One order more than the page, only to learn whether another page exists.
  const values = [orgId, to, newestOrderId, after.date, after.orderId, limit + 1];
  const { rows } = await db.query<Line>(REPORT_SQL.page, values);
  const totals = emptyTotals();
  const seen = new Set<number>();
  let next: Cursor | null = null;
  let last: Cursor = after;
  for (const line of rows) {
    const first = !seen.has(line.order_id);
    if (first && seen.size === limit) {
      next = last;
      break;
    }
    seen.add(line.order_id);
    last = { date: line.order_date, orderId: line.order_id };
    const sum = { orders: 0, units: line.quantity ?? 0, cents: Number(line.cents ?? 0) };
    const month = (totals.months[line.order_date.slice(0, 7)] ??= blank());
    const customer = (totals.customers[line.customer_id] ??= { name: line.customer, ...blank() });
    for (const target of [totals, month, customer]) add(target, { ...sum, orders: first ? 1 : 0 });
    // A product appears at most once per order, so each line is one order of it.
    if (line.product_id !== null) {
      add((totals.products[line.product_id] ??= { name: line.product!, ...blank() }), { ...sum, orders: 1 });
    }
  }
  return { totals, next };
}

export function mergeTotals(into: Totals, part: Totals): void {
  add(into, part);
  for (const [month, sum] of Object.entries(part.months)) add((into.months[month] ??= blank()), sum);
  for (const group of ["products", "customers"] as const) {
    for (const [id, named] of Object.entries(part[group])) {
      add((into[group][id] ??= { name: named.name, ...blank() }), named);
    }
  }
}

// The saved shape: money as decimal strings, biggest first, only the top ones.
export interface ReportRow {
  name: string;
  orders: number;
  units: number;
  revenue: string;
}
export interface Report {
  orders: number;
  units: number;
  revenue: string;
  months: ReportRow[];
  products: ReportRow[];
  customers: ReportRow[];
  productCount: number;
  customerCount: number;
}

export const money = (cents: number): string => (cents / 100).toFixed(2);

const row = (name: string, sum: Sum): ReportRow => ({
  name,
  orders: sum.orders,
  units: sum.units,
  revenue: money(sum.cents),
});

function top(group: Record<string, Named>): ReportRow[] {
  return Object.values(group)
    .sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name))
    .slice(0, TOP_KEPT)
    .map((named) => row(named.name, named));
}

export function finishReport(totals: Totals): Report {
  return {
    orders: totals.orders,
    units: totals.units,
    revenue: money(totals.cents),
    months: Object.keys(totals.months)
      .sort()
      .map((month) => row(month, totals.months[month]!)),
    products: top(totals.products),
    customers: top(totals.customers),
    productCount: Object.keys(totals.products).length,
    customerCount: Object.keys(totals.customers).length,
  };
}

// The year that ends on `to`: the day after the same date a year earlier.
export function yearEnding(to: string): { from: string; to: string } {
  const start = new Date(`${to}T00:00:00Z`);
  start.setUTCFullYear(start.getUTCFullYear() - 1);
  start.setUTCDate(start.getUTCDate() + 1);
  return { from: start.toISOString().slice(0, 10), to };
}
