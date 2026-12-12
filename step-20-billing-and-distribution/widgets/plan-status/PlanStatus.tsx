// The plan screen: numbers only. No price list and no checkout in here, so it
// can be shown by any host (step 20).
import { BarList, Panel } from "../shared/ui";
import type { View } from "./data";

export function PlanStatus({ view }: { view: View }) {
  if (view.kind === "loading") return <p className="note">Loading your plan…</p>;
  if (view.kind === "no-host") return <p className="note">This screen opens inside a chat. Ask for your plan there.</p>;
  if (view.kind === "message") return <p className="note">{view.message}</p>;
  const { plan } = view;
  return (
    <Panel title={plan.name ? `${plan.name} plan` : "Monthly usage"} note={`The count starts again on ${plan.resetsOn}.`}>
      <BarList
        rows={[
          {
            label: "Units used this month",
            value: `${plan.used} of ${plan.limit}`,
            share: plan.limit > 0 ? Math.min(plan.used / plan.limit, 1) : 0,
          },
        ]}
      />
      <p className="note">
        {plan.remaining} left. Sales reports and bulk imports are {plan.backgroundWork ? "included" : "not included"}.
      </p>
    </Panel>
  );
}
