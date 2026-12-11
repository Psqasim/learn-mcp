// The report screen, as a pure function of what to show. Names come from the
// database and are placed as plain text by React, which escapes them.
import { formatMoney, plural } from "../shared/format";
import { MoneyTable, ReportCard } from "../shared/report";
import { heading, stillWorking, type View } from "./data";

interface Props {
  view: View;
  onRefresh: () => void;
}

export function TaskStatus({ view, onRefresh }: Props) {
  if (view.kind === "loading") return <p className="note">Starting the report…</p>;
  if (view.kind === "no-host") return <p className="note">This screen opens inside a chat. Ask for a report there.</p>;
  if (view.kind === "message") return <p className="note">{view.message}</p>;
  if (view.kind === "started") return <p className="note" role="status">The report has started…</p>;

  const { report } = view;
  return (
    <ReportCard
      title={heading(report.state)}
      status={`${report.from} to ${report.to}${stillWorking(view) ? ` · step: ${report.currentStep}` : ""}`}
      working={stillWorking(view)}
      reason={report.reason}
      onRefresh={onRefresh}
    >
      {report.summary && (
        <>
          <p className="total">
            {formatMoney(report.summary.revenue)} · {plural(report.summary.orders, "order")} ·{" "}
            {plural(report.summary.units, "unit")}
          </p>
          <MoneyTable title="By month" rows={report.summary.months} />
          <MoneyTable title="Top products" rows={report.summary.topProducts} />
        </>
      )}
    </ReportCard>
  );
}
