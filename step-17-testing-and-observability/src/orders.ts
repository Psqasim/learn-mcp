// The order tools' queries: list_orders (a page of orders, with filters) and
// get_sales_summary (totals grouped by month, product or customer).
//
// Same rules as sales.ts: every statement is fixed text written here, filters
// on `org_id = $1` ($1 is always the verified company), and joins on org_id.
// Optional filters are passed as NULL rather than by building SQL at run
// time, so the statements never change and a test can read every one of them.
import type { Client } from "pg";
import { recordOrderEvents } from "./events";
import { LINE_TOTAL, type Row } from "./sales";

// ---------------------------------------------------------------------------
// list_orders: keyset ("cursor") pagination.
//
// Orders are listed newest first, by (order_date, order_id). A page ends at
// some order; the cursor remembers that order's (date, id), and the next page
// starts strictly after it. Unlike OFFSET, the database doesn't re-read the
// skipped rows, and an order added meanwhile can't shift a page so that an
// existing row shows up twice or gets skipped. An order added while someone
// is paging, newer than the cursor, isn't in the rest of that run: paging
// isn't a snapshot, and starting again from the first page shows it.

export interface OrderFilters {
  from: string | null; // YYYY-MM-DD, inclusive
  to: string | null; // YYYY-MM-DD, inclusive
  customer: string | null; // exact name, any letter case
  product: string | null; // exact name: orders with at least one line of it
}

// The rows an order list and its totals are taken from: the company's orders
// with their customer and lines, narrowed by the optional filters $2 to $5.
const MATCHING_ORDERS = `
  FROM sales.orders AS o
  JOIN sales.customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
    AND ($4::text IS NULL OR lower(c.name) = lower($4::text))
    AND ($5::text IS NULL OR EXISTS (
          SELECT 1
          FROM sales.order_items AS pi
          JOIN sales.products AS p ON p.org_id = pi.org_id AND p.product_id = pi.product_id
          WHERE pi.org_id = o.org_id AND pi.order_id = o.order_id AND lower(p.name) = lower($5::text)))`;

export const ORDER_SQL = {
  // One page. $6/$7 are the cursor (NULL on the first page), $8 the page size
  // plus one: the extra row only tells us whether another page exists.
  page: `
    SELECT o.order_id,
           o.order_number,
           to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
           c.name AS customer,
           c.city,
           count(*)::int AS lines,
           sum(i.quantity)::int AS units,
           sum(${LINE_TOTAL})::numeric(12,2) AS order_total
    ${MATCHING_ORDERS}
      AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::int))
    GROUP BY o.order_id, o.order_number, o.order_date, c.name, c.city
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT $8`,
  // The short summary that goes with every page: all matching orders, not
  // only this page, so the model knows how much is left without paging.
  totals: `
    SELECT count(DISTINCT o.order_id)::int AS orders,
           coalesce(sum(${LINE_TOTAL}), 0)::numeric(12,2) AS revenue
    ${MATCHING_ORDERS}`,
};

// The cursor is opaque to the model: base64url of the last order's date and
// id. Nothing secret is in it, and a forged cursor still only reaches the
// caller's own company, because $1 and row-level security decide that.
interface CursorPosition {
  date: string;
  id: number;
}

export function encodeCursor(position: CursorPosition): string {
  return btoa(JSON.stringify([position.date, position.id]))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// The largest value of a Postgres `integer`, the type of order_id.
const MAX_PG_INTEGER = 2_147_483_647;

// A real calendar date: "2026-02-30" passes a pattern check but not this one,
// because Date rolls it over to March.
function isCalendarDate(text: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && new Date(`${text}T00:00:00Z`).toISOString().startsWith(text);
}

// Returns null for anything that isn't a well-formed cursor, so a hand-made
// one with an impossible date or an id too big for Postgres gets the clear
// "cursor isn't valid" answer instead of a database error. (The cursor isn't
// signed: a caller can still move their own position, but only ever within
// their own company's orders.)
export function decodeCursor(cursor: string): CursorPosition | null {
  try {
    const json = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
    const value: unknown = JSON.parse(json);
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === "string" &&
      isCalendarDate(value[0]) &&
      Number.isInteger(value[1]) &&
      value[1] > 0 &&
      value[1] <= MAX_PG_INTEGER
    ) {
      return { date: value[0], id: value[1] };
    }
  } catch {
    // fall through: not base64 or not JSON
  }
  return null;
}

export interface OrderPage {
  orders: Row[];
  nextCursor: string | null;
  totals: { orders: number; revenue: string };
}

export async function listOrders(
  db: Client,
  orgId: string,
  filters: OrderFilters,
  limit: number,
  after: CursorPosition | null,
): Promise<OrderPage> {
  const filterParams = [orgId, filters.from, filters.to, filters.customer, filters.product];
  const { rows } = await db.query<Row & { order_id: number; order_date: string }>(ORDER_SQL.page, [
    ...filterParams,
    after?.date ?? null,
    after?.id ?? null,
    limit + 1,
  ]);
  const totals = (await db.query<{ orders: number; revenue: string }>(ORDER_SQL.totals, filterParams)).rows[0] ?? {
    orders: 0,
    revenue: "0.00",
  };

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor = rows.length > limit && last ? encodeCursor({ date: last.order_date, id: last.order_id }) : null;
  // order_id is an internal key: it travels only inside the cursor.
  const orders = page.map(({ order_id: _internal, ...order }) => order);
  return { orders, nextCursor, totals };
}

// ---------------------------------------------------------------------------
// create_order: one order and its lines, written in one transaction.
//
// The caller (server.ts) runs createOrder inside forTenant's transaction, so if any
// step fails, nothing is saved. The model names the customer and products;
// the ids, the order number and the prices are decided here, never taken
// from the model.

// A request we refuse on purpose (an unknown name, an ambiguous customer or product).
// Thrown inside the transaction, so it rolls back like any other failure,
// and its message is safe to show the model.
export class OrderRejected extends Error {}

export const CREATE_ORDER_SQL = {
  // A customer by exact name or email, any letter case.
  customer: `
    SELECT customer_id, name, city
    FROM sales.customers
    WHERE org_id = $1 AND (lower(name) = lower($2) OR lower(email) = lower($2))`,
  // The products by exact name, any letter case, with today's list price.
  products: `
    SELECT product_id, name, list_price
    FROM sales.products
    WHERE org_id = $1 AND lower(name) = ANY ($2::text[])`,
  order: `
    INSERT INTO sales.orders (org_id, order_number, customer_id, order_date)
    VALUES ($1, $2, $3, $4::date)
    RETURNING order_id`,
  // unit_price is copied from the catalog's list_price HERE, in the database,
  // at the moment of the sale (the copy on purpose from step 5): a later
  // price change never alters this order.
  items: `
    INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
    SELECT $1, $2, p.product_id, x.quantity, p.list_price
    FROM unnest($3::int[], $4::int[]) AS x (product_id, quantity)
    JOIN sales.products AS p ON p.org_id = $1 AND p.product_id = x.product_id`,
  // What was saved, read back, so the answer shows the stored truth.
  saved: `
    SELECT p.name AS product, i.quantity, i.unit_price,
           (${LINE_TOTAL})::numeric(12,2) AS line_total
    FROM sales.order_items AS i
    JOIN sales.products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
    WHERE i.org_id = $1 AND i.order_id = $2
    ORDER BY p.name`,
};

export interface NewOrder {
  customer: string;
  items: { product: string; quantity: number }[];
  orderDate: string; // YYYY-MM-DD
  // Set only by the server (submit_draft), never from tool input: the same
  // number on a retry means the same order can't be saved twice.
  orderNumber?: string;
}

export interface CreatedOrder {
  orderNumber: string;
  orderDate: string;
  customer: string;
  city: string;
  lines: Row[];
  orderTotal: string;
}

// SO-20261205-3F9A1C2B: the date plus 8 random hex characters. The UNIQUE
// (org_id, order_number) key would refuse the rare repeat.
function newOrderNumber(orderDate: string): string {
  return `SO-${orderDate.replace(/-/g, "")}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

export async function createOrder(db: Client, orgId: string, order: NewOrder): Promise<CreatedOrder> {
  const customers = (
    await db.query<{ customer_id: number; name: string; city: string }>(CREATE_ORDER_SQL.customer, [
      orgId,
      order.customer,
    ])
  ).rows;
  // The same words whether the customer doesn't exist or belongs to another
  // company: nothing here hints at other companies' data.
  if (customers.length === 0) {
    throw new OrderRejected(
      `No customer named "${order.customer}" in your company. Check the spelling, or ask the user for the ` +
        "customer's exact name or email. Nothing was saved.",
    );
  }
  if (customers.length > 1) {
    throw new OrderRejected(
      `${customers.length} customers are named "${order.customer}". Ask the user for this customer's email ` +
        "and pass it as customer instead. Nothing was saved.",
    );
  }
  const customer = customers[0]!;

  const wanted = order.items.map((item) => item.product.toLowerCase());
  const products = (
    await db.query<{ product_id: number; name: string; list_price: string }>(CREATE_ORDER_SQL.products, [
      orgId,
      wanted,
    ])
  ).rows;
  // The table's UNIQUE (org_id, name) is case-sensitive, so "Sugar 1kg" and
  // "SUGAR 1KG" can both exist. A Map keyed by the lowercase name would quietly
  // keep one of them, so refuse instead, as for a customer with a shared name.
  const byName = new Map<string, { name: string }[]>();
  for (const p of products) byName.set(p.name.toLowerCase(), [...(byName.get(p.name.toLowerCase()) ?? []), p]);
  const ambiguous = [...byName.values()].filter((matches) => matches.length > 1);
  if (ambiguous.length > 0) {
    const names = ambiguous.map((matches) => matches.map((p) => `"${p.name}"`).join(" and ")).join("; ");
    throw new OrderRejected(
      `More than one product matches: ${names}. Ask the user which one they mean and pass its name exactly. ` +
        "Nothing was saved.",
    );
  }
  const idByName = new Map(products.map((p) => [p.name.toLowerCase(), p.product_id]));
  const missing = order.items.filter((item) => !idByName.has(item.product.toLowerCase())).map((i) => i.product);
  if (missing.length > 0) {
    throw new OrderRejected(
      `No product named ${missing.map((m) => `"${m}"`).join(", ")} in your company's catalog. Check the exact ` +
        "product names (get_sales_summary with groupBy product lists them). Nothing was saved.",
    );
  }

  const orderNumber = order.orderNumber ?? newOrderNumber(order.orderDate);
  const inserted = await db.query<{ order_id: number }>(CREATE_ORDER_SQL.order, [
    orgId,
    orderNumber,
    customer.customer_id,
    order.orderDate,
  ]);
  const orderId = inserted.rows[0]!.order_id;
  await db.query(CREATE_ORDER_SQL.items, [
    orgId,
    orderId,
    order.items.map((item) => idByName.get(item.product.toLowerCase())!),
    order.items.map((item) => item.quantity),
  ]);

  const lines = (await db.query<Row & { line_total: string }>(CREATE_ORDER_SQL.saved, [orgId, orderId])).rows;
  // Add the totals in cents, as whole numbers, so no float rounding creeps in.
  const cents = lines.reduce((sum, line) => sum + Math.round(Number(line.line_total) * 100), 0);
  const created: CreatedOrder = {
    orderNumber,
    orderDate: order.orderDate,
    customer: customer.name,
    city: customer.city,
    lines,
    orderTotal: (cents / 100).toFixed(2),
  };
  // In this same transaction: no order without its event, no event without it.
  await recordOrderEvents(db, orgId, created);
  return created;
}

// ---------------------------------------------------------------------------
// get_sales_summary: totals grouped one way, newest month or biggest seller
// first. $2/$3 are the optional date range, $4 how many groups to return.
// total_groups (a window count over all groups) says how many there are in
// all, so the model knows when it is seeing only the top of the list.

export const SUMMARY_SQL = {
  month: `
    SELECT to_char(o.order_date, 'YYYY-MM') AS month,
           count(DISTINCT o.order_id)::int AS orders,
           sum(i.quantity)::int AS units,
           sum(${LINE_TOTAL})::numeric(12,2) AS revenue,
           count(*) OVER ()::int AS total_groups
    FROM sales.orders AS o
    JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
    GROUP BY 1
    ORDER BY 1 DESC
    LIMIT $4`,
  product: `
    SELECT p.name AS product,
           count(DISTINCT o.order_id)::int AS orders,
           sum(i.quantity)::int AS units,
           sum(${LINE_TOTAL})::numeric(12,2) AS revenue,
           count(*) OVER ()::int AS total_groups
    FROM sales.orders AS o
    JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN sales.products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
    GROUP BY p.product_id, p.name
    ORDER BY revenue DESC, p.name
    LIMIT $4`,
  customer: `
    SELECT c.name AS customer,
           c.city,
           count(DISTINCT o.order_id)::int AS orders,
           sum(i.quantity)::int AS units,
           sum(${LINE_TOTAL})::numeric(12,2) AS revenue,
           count(*) OVER ()::int AS total_groups
    FROM sales.orders AS o
    JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
    JOIN sales.customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)
    GROUP BY c.customer_id, c.name, c.city
    ORDER BY revenue DESC, c.name
    LIMIT $4`,
};

export type SummaryGrouping = keyof typeof SUMMARY_SQL;
export const SUMMARY_GROUPINGS = Object.keys(SUMMARY_SQL) as [SummaryGrouping, ...SummaryGrouping[]];

export interface SalesSummary {
  groups: Row[];
  totalGroups: number;
}

export async function salesSummary(
  db: Client,
  orgId: string,
  groupBy: SummaryGrouping,
  range: { from: string | null; to: string | null },
  limit: number,
): Promise<SalesSummary> {
  const { rows } = await db.query<Row & { total_groups: number }>(SUMMARY_SQL[groupBy], [
    orgId,
    range.from,
    range.to,
    limit,
  ]);
  return {
    groups: rows.map(({ total_groups: _count, ...group }) => group),
    totalGroups: rows[0]?.total_groups ?? 0,
  };
}
