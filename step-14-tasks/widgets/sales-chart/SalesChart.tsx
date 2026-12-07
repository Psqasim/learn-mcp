// The sales chart, as a pure function of what to show. Labels come from the
// database (customer and product names) and are placed as plain text by
// React, which escapes them. The numbers beside the bars are the server's own
// exact strings; the bars only show how the groups compare.
import { formatMoney, plural } from "../shared/format";
import { GROUPINGS, type Grouping, type View } from "./data";

const TITLES: Record<Grouping, string> = { month: "Month", product: "Product", customer: "Customer" };

interface Props {
  view: View;
  onGroupBy: (groupBy: Grouping) => void;
  onRetry: () => void;
}

export function SalesChart({ view, onGroupBy, onRetry }: Props) {
  if (view.kind === "loading") return <p className="note">Waiting for the sales summary…</p>;
  if (view.kind === "no-host") return <p className="note">This screen opens inside a chat. Ask for your sales there.</p>;
  if (view.kind === "error") {
    return (
      <div role="alert" className="error">
        <p>{view.message}</p>
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <section aria-label="Sales chart">
      <h1>Sales by {view.groupBy}</h1>
      <div className="switch" role="group" aria-label="Group sales by">
        {GROUPINGS.map((g) => (
          <button
            key={g}
            type="button"
            aria-pressed={g === view.groupBy}
            disabled={view.switchingTo !== null}
            onClick={() => g !== view.groupBy && onGroupBy(g)}
          >
            {view.switchingTo === g ? "Loading…" : TITLES[g]}
          </button>
        ))}
      </div>
      {view.groups.length === 0 ? (
        <p className="note">{view.emptyText || "No sales in this range."}</p>
      ) : (
        <ul className="bars">
          {view.groups.map((group) => (
            <li key={`${group.label}|${group.detail}`}>
              <div className="label">
                {group.label}
                {group.detail && <span className="note"> · {group.detail}</span>}
              </div>
              <div className="track" aria-hidden="true">
                <span className="fill" style={{ width: `${Math.max(group.share * 100, group.share > 0 ? 1 : 0)}%` }} />
              </div>
              <div className="value">{formatMoney(group.revenue)}</div>
              <div className="meta note">
                {plural(group.orders, "order")} · {plural(group.units, "unit")}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="note">
        Showing {view.groups.length} of {view.totalGroups}
        {view.totalGroups > view.groups.length ? " groups, the biggest first. Narrow the dates to see others." : ""}
      </p>
      {view.switchError && (
        <p role="alert" className="error">
          {view.switchError}
        </p>
      )}
    </section>
  );
}
