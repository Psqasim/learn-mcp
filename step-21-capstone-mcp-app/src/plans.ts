// The three plans and what a tool call costs. Pure data and pure functions: no
// database, no network. billing.plans in Neon holds the same numbers for
// reporting, and test/billing.test.ts fails if they drift apart.
export const PLAN_CODES = ["free", "pro", "team"] as const;
export type PlanCode = (typeof PLAN_CODES)[number];
export type PaidPlan = Exclude<PlanCode, "free">;

export interface Plan {
  name: string;
  priceUsd: number;
  monthlyUnits: number;
  // Purchase orders (creating, approving, receiving, cancelling) are what a
  // company pays for; looking at stock and recording movements are free.
  purchasing: boolean;
}

export const PLANS: Record<PlanCode, Plan> = {
  free: { name: "Free", priceUsd: 0, monthlyUnits: 50, purchasing: false },
  pro: { name: "Pro", priceUsd: 29, monthlyUnits: 2_000, purchasing: true },
  team: { name: "Team", priceUsd: 99, monthlyUnits: 10_000, purchasing: true },
};

// Tools that need a plan with purchasing.
export const PURCHASING_TOOLS: ReadonlySet<string> = new Set([
  "create_purchase_order",
  "approve_purchase_order",
  "receive_purchase_order",
  "cancel_purchase_order",
]);

// Looking at your own plan and paying for it are never charged, so a company
// at its limit can still see why and upgrade.
const FREE_TOOLS = new Set(["get_my_plan", "upgrade_plan"]);

export function toolUnits(tool: string): number {
  if (FREE_TOOLS.has(tool)) return 0;
  if (PURCHASING_TOOLS.has(tool)) return 5;
  // A dashboard runs several queries.
  if (tool === "show_inventory_dashboard") return 3;
  return 1;
}

// Usage is counted per calendar month, in UTC.
export function usagePeriod(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export function resetDate(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export function isPaidPlan(value: unknown): value is PaidPlan {
  return value === "pro" || value === "team";
}
