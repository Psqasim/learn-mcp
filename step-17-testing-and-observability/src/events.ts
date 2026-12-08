// The events this server raises, and the outbox they are written to.
//
// Writing is part of the change: recordOrderEvents runs inside createOrder's
// transaction. Publishing happens later (src/event-delivery.ts), so a slow
// subscriber never slows an order down.
//
// An event carries just enough to act on, never a whole record: no email,
// address or order lines. The model asks a tool for more. A customer name is
// text someone typed, so every reader treats event data as data.
import { inSpan } from "./observe";
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { z } from "zod";
import { LINE_TOTAL } from "./sales";
import { tenantEnvelope, type TenantContext } from "./tenant";

export const EVENTS = {
  // Raised once for each order recorded by create_order or submit_draft.
  "order.created": {
    description:
      "A new sales order was recorded in your company. Follow up with list_orders for its lines, or " +
      "get_sales_summary for the effect on sales.",
    payload: z.object({
      orderNumber: z.string(),
      total: z.string().describe("An exact decimal string, in the company's currency."),
      customerName: z.string(),
    }),
  },
  // Raised once a month, when that month's sales first reach the company's
  // monthly target (update_company_settings, monthlyTarget).
  "sales.threshold_reached": {
    description:
      "This month's sales reached your company's monthly target. Follow up with generate_sales_report for a " +
      "report, or get_sales_summary to show the chart.",
    payload: z.object({
      month: z.string().describe("YYYY-MM."),
      total: z.string().describe("The month's sales when the target was reached, an exact decimal string."),
      threshold: z.string().describe("The target that was reached, an exact decimal string."),
    }),
  },
} as const;

export type EventName = keyof typeof EVENTS;
export const EVENT_NAMES = Object.keys(EVENTS) as [EventName, ...EventName[]];

export const EVENT_SQL = {
  // One writer per company at a time, until its transaction ends: keeps the
  // outbox in commit order, and lets only one order see the target crossed.
  lock: `SELECT pg_advisory_xact_lock(hashtext('events:' || $1))`,
  add: `INSERT INTO sales.event_outbox (org_id, name, dedupe_key, data)
    VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (org_id, dedupe_key) DO NOTHING`,
  target: `SELECT monthly_target::text AS target FROM sales.company_settings
    WHERE org_id = $1 AND monthly_target > 0`,
  // The total of the month that starts on $2, and whether it reached $3.
  month: `SELECT coalesce(sum(${LINE_TOTAL}), 0)::numeric(14,2)::text AS total,
      coalesce(sum(${LINE_TOTAL}), 0) >= $3::numeric AS reached
    FROM sales.orders AS o
    JOIN sales.order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date < $2::date + interval '1 month'`,
  pending: `SELECT event_id, name FROM sales.event_outbox
    WHERE org_id = $1 AND published_at IS NULL ORDER BY created_at, event_id LIMIT 50`,
  published: `UPDATE sales.event_outbox SET published_at = now()
    WHERE org_id = $1 AND event_id = $2 AND published_at IS NULL`,
  find: `SELECT event_id, name, data, created_at FROM sales.event_outbox WHERE org_id = $1 AND event_id = $2`,
  // Newest first, optionally one name: what list_recent_events shows.
  recent: `SELECT event_id, name, data, created_at FROM sales.event_outbox
    WHERE org_id = $1 AND ($2::text IS NULL OR name = $2) ORDER BY created_at DESC, event_id DESC LIMIT $3`,
  // events/poll: where "now" is, and what came after a cursor.
  latest: `SELECT created_at::text AS at, event_id FROM sales.event_outbox
    WHERE org_id = $1 AND name = $2 ORDER BY created_at DESC, event_id DESC LIMIT 1`,
  after: `SELECT event_id, name, data, created_at, created_at::text AS at FROM sales.event_outbox
    WHERE org_id = $1 AND name = $2 AND (created_at, event_id) > ($3::timestamptz, $4::uuid)
    ORDER BY created_at, event_id LIMIT $5`,
};

export interface EventRow {
  event_id: string;
  name: EventName;
  data: Record<string, string>;
  created_at: Date;
}

// An event as every delivery mode sends it (the extension's EventOccurrence).
export function occurrence(row: EventRow) {
  return { eventId: row.event_id, name: row.name, timestamp: row.created_at.toISOString(), data: row.data };
}

// Called inside the order's own transaction (createOrder).
export async function recordOrderEvents(
  db: Client,
  orgId: string,
  order: { orderNumber: string; orderTotal: string; customer: string; orderDate: string },
  today: string = new Date().toISOString().slice(0, 10),
): Promise<void> {
  await db.query(EVENT_SQL.lock, [orgId]);
  const created = { orderNumber: order.orderNumber, total: order.orderTotal, customerName: order.customer };
  await db.query(EVENT_SQL.add, [orgId, "order.created", `order:${order.orderNumber}`, JSON.stringify(created)]);

  // Only this month's target: an order backdated to an old month is not news.
  const month = today.slice(0, 7);
  if (!order.orderDate.startsWith(month)) return;
  const target = (await db.query<{ target: string }>(EVENT_SQL.target, [orgId])).rows[0]?.target;
  if (!target) return;
  const sum = (await db.query<{ total: string; reached: boolean }>(EVENT_SQL.month, [orgId, `${month}-01`, target])).rows[0]!;
  if (!sum.reached) return;
  const reached = { month, total: sum.total, threshold: target };
  await db.query(EVENT_SQL.add, [orgId, "sales.threshold_reached", `threshold:${month}:${target}`, JSON.stringify(reached)]);
}

// "Publish this company's waiting events", sent after the change committed.
// A send that fails loses nothing: the rows stay unpublished and go out with
// the next message, or the hourly sweep.
export async function requestPublish(tenant: TenantContext): Promise<void> {
  try {
    await inSpan("queue.send events", { "tenant.org": tenant.orgId }, () =>
      env.EVENTS_QUEUE.send({ kind: "publish", ...tenantEnvelope(tenant) }),
    );
  } catch (error) {
    console.error("Events not queued yet:", error instanceof Error ? error.message : error);
  }
}
