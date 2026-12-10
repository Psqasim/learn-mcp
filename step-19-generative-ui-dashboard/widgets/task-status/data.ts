// What the report screen shows, worked out from a tool result. Pure, so it can
// be tested without a browser.
import { resultText } from "../shared/format";

export interface Row {
  name: string;
  revenue: string;
}

export interface Report {
  reportId: string;
  state: string;
  currentStep: string;
  from: string;
  to: string;
  reason: string | null;
  summary: { orders: number; units: number; revenue: string; months: Row[]; topProducts: Row[] } | null;
}

export type View =
  | { kind: "loading" }
  | { kind: "no-host" }
  | { kind: "message"; message: string }
  | { kind: "started"; reportId: string }
  | { kind: "report"; report: Report };

interface ToolResultLike {
  isError?: boolean;
  structuredContent?: unknown;
  content?: ReadonlyArray<{ type: string; text?: string }>;
}

export function viewFromResult(result: ToolResultLike): View {
  const data = result.structuredContent as Partial<Report> | undefined;
  if (result.isError || typeof data?.reportId !== "string") {
    return { kind: "message", message: resultText(result) || "Ask for the report status in the chat." };
  }
  if (typeof data.state !== "string") return { kind: "started", reportId: data.reportId };
  return { kind: "report", report: data as Report };
}

// Keep asking while the work is still going.
export const stillWorking = (view: View): boolean =>
  view.kind === "started" || (view.kind === "report" && view.report.state === "running");

export const reportIdOf = (view: View): string | null =>
  view.kind === "started" ? view.reportId : view.kind === "report" ? view.report.reportId : null;

const HEADINGS: Record<string, string> = {
  running: "Building the report",
  awaiting_confirmation: "Waiting for your confirmation",
  awaiting_approval: "Ready, waiting for an admin to approve",
  published: "Published",
  refused: "Not published",
  expired: "Expired",
  failed: "Failed",
  cancelled: "Cancelled",
};
export const heading = (state: string): string => HEADINGS[state] ?? state;
