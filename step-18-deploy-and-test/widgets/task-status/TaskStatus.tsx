// The report screen, as a pure function of what to show. Names come from the
// database and are placed as plain text by React, which escapes them.
import { formatMoney, plural } from "../shared/format";
import { heading, stillWorking, type Row, type View } from "./data";

interface Props {
  view: View;
  onRefresh: () => void;
}

function Rows({ title, rows }: { title: string; rows: Row[] }) {
  if (rows.length === 0) return null;
  return (
    <table>
      <caption>{title}</caption>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>
            <th scope="row">{row.name}</th>
            <td>{formatMoney(row.revenue)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function TaskStatus({ view, onRefresh }: Props) {
  if (view.kind === "loading") return <p className="note">Starting the report…</p>;
  if (view.kind === "no-host") return <p className="note">This screen opens inside a chat. Ask for a report there.</p>;
  if (view.kind === "message") return <p className="note">{view.message}</p>;
  if (view.kind === "started") return <p className="note" role="status">The report has started…</p>;

  const { report } = view;
  return (
    <section aria-label="Sales report">
      <h1>{heading(report.state)}</h1>
      <p className="note" role="status">
        {report.from} to {report.to}
        {stillWorking(view) ? ` · step: ${report.currentStep}` : ""}
      </p>
      {stillWorking(view) && <progress aria-label="Report progress" />}
      {report.reason && <p>{report.reason}</p>}
      {report.summary && (
        <>
          <p className="total">
            {formatMoney(report.summary.revenue)} · {plural(report.summary.orders, "order")} ·{" "}
            {plural(report.summary.units, "unit")}
          </p>
          <Rows title="By month" rows={report.summary.months} />
          <Rows title="Top products" rows={report.summary.topProducts} />
        </>
      )}
      <button type="button" onClick={onRefresh}>
        Refresh
      </button>
    </section>
  );
}
