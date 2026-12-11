// The three plans (step 20) and what a tool call costs. Pure data and pure
// functions: no database, no network. billing.plans in Neon holds the same
// numbers for reporting, and test/billing.test.ts fails if they drift apart.
export const PLAN_CODES = ["free", "pro", "team"] as const;
export type PlanCode = (typeof PLAN_CODES)[number];
export type PaidPlan = Exclude<PlanCode, "free">;

export interface Plan {
  name: string;
  priceUsd: number;
  monthlyUnits: number;
  // Sales reports and bulk imports run in the background and cost the most
  // (Workflow steps, queue messages, database time), so only paid plans have them.
  backgroundWork: boolean;
}

export const PLANS: Record<PlanCode, Plan> = {
  free: { name: "Free", priceUsd: 0, monthlyUnits: 20, backgroundWork: false },
  pro: { name: "Pro", priceUsd: 29, monthlyUnits: 2_000, backgroundWork: true },
  team: { name: "Team", priceUsd: 99, monthlyUnits: 10_000, backgroundWork: true },
};

// Tools that start background work.
export const BACKGROUND_TOOLS: ReadonlySet<string> = new Set([
  "start_sales_report",
  "generate_sales_report",
  "bulk_import_orders",
]);

// Looking at your own plan and paying for it are never charged, so a company
// at its limit can still see why and upgrade. Following a job that is already
// paid for is free too: a screen asks for its status again and again.
const FREE_TOOLS = new Set(["get_my_plan", "upgrade_plan", "get_report_status", "get_import_status"]);

// A report over more than half a year reads far more data.
export const LONG_REPORT_UNITS = 500;

// No dates means the default, the last twelve months.
function isLongPeriod(args: unknown): boolean {
  const { from, to } = (args ?? {}) as { from?: unknown; to?: unknown };
  if (typeof from !== "string") return true;
  const end = typeof to === "string" ? Date.parse(to) : Date.now();
  return end - Date.parse(from) > 183 * 24 * 60 * 60 * 1000;
}

export function toolUnits(tool: string, args?: unknown): number {
  if (FREE_TOOLS.has(tool)) return 0;
  if (tool === "start_sales_report") return LONG_REPORT_UNITS;
  if (tool === "generate_sales_report") return isLongPeriod(args) ? LONG_REPORT_UNITS : 25;
  if (BACKGROUND_TOOLS.has(tool)) return 25;
  // A dashboard runs several queries.
  if (tool === "show_dashboard") return 5;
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
