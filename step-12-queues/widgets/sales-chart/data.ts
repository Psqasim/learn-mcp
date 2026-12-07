// What the chart does with a get_sales_summary result. Pure functions, so the
// tests can run them without a browser.
import { parseCents, resultText } from "../shared/format";

export type Grouping = "month" | "product" | "customer";
export const GROUPINGS: Grouping[] = ["month", "product", "customer"];

export interface Group {
  label: string;
  // Only for a customer: where they are.
  detail: string;
  orders: number;
  units: number;
  // The server's exact decimal string: this is what is shown as the number.
  revenue: string;
  // 0 to 1, how long the bar is. Used for the bar's width only.
  share: number;
}

export type View =
  | { kind: "loading" }
  | { kind: "no-host" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      groupBy: Grouping;
      groups: Group[];
      totalGroups: number;
      // The grouping being fetched after a button press, if any.
      switchingTo: Grouping | null;
      emptyText: string;
      switchError: string | null;
    };

interface ToolResultLike {
  isError?: boolean;
  content?: ReadonlyArray<{ type: string; text?: string }>;
  structuredContent?: unknown;
}

function whole(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

// Bar lengths relative to the biggest revenue, from whole cents (BigInt), so
// no float rounding decides which bar is longer. A value that isn't money gets 0.
export function barShares(revenues: string[]): number[] {
  const cents = revenues.map((r) => parseCents(r) ?? 0n);
  const max = cents.reduce((a, b) => (b > a ? b : a), 0n);
  if (max === 0n) return cents.map(() => 0);
  return cents.map((c) => Number((c * 1000n) / max) / 1000);
}

export function viewFromResult(result: ToolResultLike): View {
  if (result.isError) {
    return { kind: "error", message: resultText(result) || "The sales summary could not be loaded." };
  }
  const data = result.structuredContent as
    | { groupBy?: unknown; groups?: unknown[]; totalGroups?: unknown }
    | undefined;
  const groupBy = GROUPINGS.find((g) => g === data?.groupBy);
  if (!data || !groupBy || !Array.isArray(data.groups)) {
    return { kind: "error", message: "The server's answer had no sales groups." };
  }
  let groups = data.groups.map((row): Omit<Group, "share"> => {
    const r = (typeof row === "object" && row !== null ? row : {}) as Record<string, unknown>;
    return {
      label: text(r[groupBy]),
      detail: groupBy === "customer" ? text(r.city) : "",
      orders: whole(r.orders),
      units: whole(r.units),
      revenue: text(r.revenue),
    };
  });
  // The server lists months newest first; a chart over time reads oldest first.
  if (groupBy === "month") groups = [...groups].reverse();
  const shares = barShares(groups.map((g) => g.revenue));
  return {
    kind: "ready",
    groupBy,
    groups: groups.map((g, i) => ({ ...g, share: shares[i] ?? 0 })),
    totalGroups: whole(data.totalGroups),
    switchingTo: null,
    emptyText: resultText(result),
    switchError: null,
  };
}
