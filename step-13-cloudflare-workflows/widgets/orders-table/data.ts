// What the widget does with a list_orders result: turn the structured content
// into rows it can show, and decide what to show when something is wrong.
// Pure functions, so tests can run them without a browser.
import { resultText } from "../shared/format";

export interface OrderRow {
  orderNumber: string;
  orderDate: string;
  customer: string;
  city: string;
  lines: number;
  units: number;
  orderTotal: string;
}

export interface Totals {
  orders: number;
  revenue: string;
}

export type View =
  | { kind: "loading" }
  | { kind: "no-host" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      orders: OrderRow[];
      totals: Totals;
      nextCursor: string | null;
      loadingMore: boolean;
      // A failed "Load more": the rows already shown stay, with this under them.
      moreError: string | null;
      // The server's own words when nothing matched.
      emptyText: string;
    };

// At most this many rows are shown, however many pages are loaded: a table of
// thousands of rows is not something to read in a chat.
export const MAX_ROWS_SHOWN = 200;

function text(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function whole(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0;
}

// One row of the server's `orders` array (snake_case column names from SQL).
export function toOrderRow(row: unknown): OrderRow {
  const r = (typeof row === "object" && row !== null ? row : {}) as Record<string, unknown>;
  return {
    orderNumber: text(r.order_number),
    orderDate: text(r.order_date),
    customer: text(r.customer),
    city: text(r.city),
    lines: whole(r.lines),
    units: whole(r.units),
    orderTotal: text(r.order_total),
  };
}

interface ToolResultLike {
  isError?: boolean;
  content?: ReadonlyArray<{ type: string; text?: string }>;
  structuredContent?: unknown;
}

// A list_orders result -> what to show. An error result shows its message.
export function viewFromResult(result: ToolResultLike): View {
  if (result.isError) {
    return { kind: "error", message: resultText(result) || "The order list could not be loaded." };
  }
  const data = result.structuredContent as
    | { orders?: unknown[]; nextCursor?: unknown; totals?: { orders?: unknown; revenue?: unknown } }
    | undefined;
  if (!data || !Array.isArray(data.orders)) {
    return { kind: "error", message: "The server's answer had no order list." };
  }
  return {
    kind: "ready",
    orders: data.orders.map(toOrderRow),
    totals: { orders: whole(data.totals?.orders), revenue: text(data.totals?.revenue) || "0.00" },
    nextCursor: typeof data.nextCursor === "string" ? data.nextCursor : null,
    loadingMore: false,
    moreError: null,
    emptyText: resultText(result),
  };
}

// Add the next page below the rows already shown (never above them, never twice).
export function appendPage(current: Extract<View, { kind: "ready" }>, next: View): Extract<View, { kind: "ready" }> {
  if (next.kind !== "ready") {
    return {
      ...current,
      loadingMore: false,
      moreError: next.kind === "error" ? next.message : "The next page could not be loaded.",
    };
  }
  const seen = new Set(current.orders.map((o) => o.orderNumber));
  const added = next.orders.filter((o) => !seen.has(o.orderNumber));
  return {
    ...current,
    orders: [...current.orders, ...added].slice(0, MAX_ROWS_SHOWN),
    totals: next.totals,
    nextCursor: next.nextCursor,
    loadingMore: false,
    moreError: null,
  };
}
