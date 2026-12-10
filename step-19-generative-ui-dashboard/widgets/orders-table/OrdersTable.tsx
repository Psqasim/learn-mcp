// The orders table, as a pure function of what to show. Everything that comes
// from the database (customer names, cities, order numbers) is placed as plain
// text by React, which escapes it: a customer called "<img onerror=...>" is
// shown as those characters and never runs. Nothing here writes HTML from a
// string (a test scans every widget source for that).
import { formatMoney, plural } from "../shared/format";
import { MAX_ROWS_SHOWN, type View } from "./data";

interface Props {
  view: View;
  onLoadMore: () => void;
  onRetry: () => void;
}

export function OrdersTable({ view, onLoadMore, onRetry }: Props) {
  if (view.kind === "loading") {
    return <p className="note">Waiting for the order list…</p>;
  }
  if (view.kind === "no-host") {
    return <p className="note">This screen opens inside a chat. Ask for your orders there.</p>;
  }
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

  const shown = view.orders.length;
  const capped = shown >= MAX_ROWS_SHOWN && view.nextCursor !== null;
  return (
    <section aria-label="Orders">
      <h1>
        {plural(view.totals.orders, "order")}, total {formatMoney(view.totals.revenue)}
      </h1>
      {shown === 0 ? (
        <p className="note">{view.emptyText || "No orders match."}</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Date</th>
                <th scope="col">Customer</th>
                <th scope="col">City</th>
                <th scope="col" className="num">
                  Lines
                </th>
                <th scope="col" className="num">
                  Units
                </th>
                <th scope="col" className="num">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {view.orders.map((order) => (
                <tr key={order.orderNumber}>
                  <td>{order.orderNumber}</td>
                  <td>{order.orderDate}</td>
                  <td>{order.customer}</td>
                  <td>{order.city}</td>
                  <td className="num">{order.lines}</td>
                  <td className="num">{order.units}</td>
                  <td className="num">{formatMoney(order.orderTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <footer>
        <span className="note">
          Showing {shown} of {view.totals.orders}
        </span>
        {view.nextCursor !== null && !capped && (
          <button type="button" onClick={onLoadMore} disabled={view.loadingMore}>
            {view.loadingMore ? "Loading…" : "Load more"}
          </button>
        )}
        {capped && (
          <span className="note">
            {MAX_ROWS_SHOWN} rows is the most shown here. Narrow it by date or customer to see the rest.
          </span>
        )}
      </footer>
      {view.moreError && (
        <p role="alert" className="error">
          {view.moreError}
        </p>
      )}
    </section>
  );
}
