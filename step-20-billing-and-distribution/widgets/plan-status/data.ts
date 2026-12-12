// Reads get_my_plan's structured result, trusting nothing about its shape.
export interface PlanData {
  name?: string;
  used: number;
  limit: number;
  remaining: number;
  resetsOn: string;
  backgroundWork: boolean;
}

export type View = { kind: "loading" } | { kind: "no-host" } | { kind: "message"; message: string } | { kind: "plan"; plan: PlanData };

export function viewFromResult(result: { structuredContent?: unknown; isError?: boolean }): View {
  const d = result.structuredContent as Partial<PlanData> | undefined;
  if (
    result.isError ||
    !d ||
    (d.name !== undefined && typeof d.name !== "string") ||
    typeof d.used !== "number" ||
    typeof d.limit !== "number" ||
    typeof d.remaining !== "number" ||
    typeof d.resetsOn !== "string"
  ) {
    return { kind: "message", message: "The plan could not be shown. Ask for it again in the chat." };
  }
  return { kind: "plan", plan: { ...(d as PlanData), backgroundWork: d.backgroundWork === true } };
}
