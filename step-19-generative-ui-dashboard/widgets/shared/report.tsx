// The library's report parts (step 19): the shell of a report that runs in the
// background (title, status, progress, outcome, refresh) and a captioned table
// of names and money. Every string is placed as text by React.
import type { ReactNode } from "react";
import { formatMoney } from "./format";
import "./report.css";

interface ReportProps {
  title: string;
  status: string;
  // Shows the progress bar while the job has not finished.
  working: boolean;
  reason?: string | null;
  onRefresh: () => void;
  children?: ReactNode;
}

export function ReportCard({ title, status, working, reason, onRefresh, children }: ReportProps) {
  return (
    <section aria-label="Sales report">
      <h1>{title}</h1>
      <p className="note" role="status">
        {status}
      </p>
      {working && <progress aria-label="Report progress" />}
      {reason && <p>{reason}</p>}
      {children}
      <button type="button" onClick={onRefresh}>
        Refresh
      </button>
    </section>
  );
}

// Shows nothing when there are no rows, so a report never has an empty heading.
export function MoneyTable({ title, rows }: { title: string; rows: { name: string; revenue: string }[] }) {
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
