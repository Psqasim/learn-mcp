// The widget library (step 19): the small parts every screen is built from.
// Each takes plain props and puts every string in the page as TEXT through
// React, which escapes it: a customer called "<img onerror=...>" is shown, never
// run. Colours, fonts and radii come from the host's variables (see ui.css).
import type { ReactNode } from "react";

// A panel: a titled block. The title tells the model and the reader what it is.
export function Panel({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="panel" aria-label={title}>
      <h2>{title}</h2>
      {note && <p className="note">{note}</p>}
      {children}
    </section>
  );
}

// One headline figure with its caption and an optional change against before.
export function KpiCard({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "up" | "down" }) {
  return (
    <div className="kpi">
      <div className="kpi-label note">{label}</div>
      <div className="kpi-value">{value}</div>
      {hint && <div className={`kpi-hint ${tone ?? ""}`}>{hint}</div>}
    </div>
  );
}

export interface BarRow {
  label: string;
  detail?: string;
  value: string;
  // 0 to 1: how long the bar is. Only the bar's width; the number beside it is the server's.
  share: number;
  // A bar drawn lighter, for an estimate.
  faded?: boolean;
}

export function BarList({ rows }: { rows: BarRow[] }) {
  return (
    <ul className="bars">
      {rows.map((row) => (
        <li key={`${row.label}|${row.detail ?? ""}`}>
          <div className="label">
            {row.label}
            {row.detail && <span className="note"> · {row.detail}</span>}
          </div>
          <div className="value">{row.value}</div>
          <div className="track" aria-hidden="true">
            <span
              className={row.faded ? "fill faded" : "fill"}
              style={{ width: `${Math.max(row.share * 100, row.share > 0 ? 1 : 0)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export interface Column {
  key: string;
  title: string;
  align?: "left" | "right";
}

export function DataTable({ columns, rows }: { columns: Column[]; rows: Record<string, string>[] }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.align === "right" ? "num" : undefined}>
                {c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c.key} className={c.align === "right" ? "num" : undefined}>
                  {row[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
