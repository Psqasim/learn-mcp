// The sales dashboard, as a pure function of what to show. It is the library's
// parts in a column; which parts appear is the model's choice from a fixed list,
// and which numbers they hold is the server's, for the caller's company only.
import { BarList, DataTable, KpiCard, Panel } from "../shared/ui";
import { PERIODS, type PeriodKey, type View } from "./data";

interface Props {
  view: View;
  onPeriod: (period: PeriodKey) => void;
  onRetry: () => void;
}

export function Dashboard({ view, onPeriod, onRetry }: Props) {
  if (view.kind === "loading") return <p className="note">Waiting for the dashboard…</p>;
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
    <div aria-label="Sales dashboard">
      <h1>Sales dashboard · {view.periodLabel}</h1>
      <div className="periods" role="group" aria-label="Period">
        {PERIODS.map(([key, title]) => (
          <button
            key={key}
            type="button"
            aria-pressed={key === view.periodKey}
            disabled={view.switchingTo !== null}
            onClick={() => key !== view.periodKey && onPeriod(key)}
          >
            {view.switchingTo === key ? "Loading…" : title}
          </button>
        ))}
      </div>
      {view.switchError && (
        <p role="alert" className="error">
          {view.switchError}
        </p>
      )}

      {view.kpis && (
        <div className="kpis">
          {view.kpis.map((k) => (
            <KpiCard key={k.label} label={k.label} value={k.value} hint={k.hint} tone={k.tone} />
          ))}
        </div>
      )}
      {view.trend && (
        <Panel title="Revenue by month">
          {view.trend.length === 0 ? <p className="note">No sales in this period.</p> : <BarList rows={view.trend} />}
        </Panel>
      )}
      {view.forecast !== undefined && (
        <Panel title="Forecast" note={view.forecast?.note}>
          {view.forecast === null ? (
            <p className="note">Not enough recent sales to estimate (needs two of the last three complete months).</p>
          ) : (
            <BarList rows={view.forecast.rows} />
          )}
        </Panel>
      )}
      {view.customers && (
        <Panel title="Top customers">
          {view.customers.length === 0 ? <p className="note">No customers in this period.</p> : <BarList rows={view.customers} />}
        </Panel>
      )}
      {view.products && (
        <Panel title="Top products">
          {view.products.length === 0 ? <p className="note">No products in this period.</p> : <BarList rows={view.products} />}
        </Panel>
      )}
      {view.orders && (
        <Panel title="Recent orders">
          {view.orders.rows.length === 0 ? (
            <p className="note">No orders in this period.</p>
          ) : (
            <DataTable columns={view.orders.columns} rows={view.orders.rows} />
          )}
        </Panel>
      )}
    </div>
  );
}
