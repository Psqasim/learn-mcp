// The order form, as a pure function of what to show. Customer and product
// names, and everything the server answers, are placed as plain text by
// React, which escapes them: nothing here writes HTML from a string.
import { formatMoney, plural } from "../shared/format";
import { addLine, estimateTotal, MAX_LINES, MAX_QUANTITY, removeLine, validate, type FormState, type View } from "./form";

// What a control now holds. Read through this one helper because, in this
// project's type setup, the compiler sees an HTMLSelectElement without a
// `value` (another package's types shadow the DOM's); the browser's element
// always has one. (Typing into the controls is checked by hand in Claude and
// ChatGPT; the tests cover the form's logic and its rendering.)
function valueOf(event: { currentTarget: unknown }): string {
  return (event.currentTarget as { value: string }).value;
}

interface Props {
  view: View;
  onChange: (state: FormState) => void;
  onSubmit: () => void;
  onRetry: () => void;
}

export function OrderForm({ view, onChange, onSubmit, onRetry }: Props) {
  if (view.kind === "loading") return <p className="note">Loading the order form…</p>;
  if (view.kind === "no-host") return <p className="note">This screen opens inside a chat. Ask to record an order there.</p>;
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

  if (view.kind === "saved") {
    const { created } = view;
    return (
      <section aria-label="Order recorded">
        <h1>Order {created.orderNumber} recorded</h1>
        <p className="note">
          {created.customer} ({created.city}) · {created.orderDate}
        </p>
        <ul className="saved">
          {created.lines.map((line) => (
            <li key={line.product}>
              <span>
                {line.product} × {line.quantity}
              </span>
              <span className="num">
                {formatMoney(line.unitPrice)} each = {formatMoney(line.lineTotal)}
              </span>
            </li>
          ))}
        </ul>
        <p className="total">Total {formatMoney(created.orderTotal)}</p>
        <p className="note">The order is saved. To record another one, ask for the form again.</p>
      </section>
    );
  }

  const { options, state, notes, submit, message } = view;
  const { errors } = validate(state, options);
  // Locked while saving, and for good once it is unknown whether it was saved.
  const locked = submit !== "idle";
  const set = (patch: Partial<FormState>) => onChange({ ...state, ...patch });

  return (
    <form
      aria-label="New order"
      onSubmit={(event) => {
        event.preventDefault();
        if (errors.length === 0 && !locked) onSubmit();
      }}
    >
      <h1>New order</h1>
      {notes.map((note) => (
        <p key={note} className="note">
          {note}
        </p>
      ))}

      <label className="field">
        <span>Customer</span>
        <select value={state.customerRef} disabled={locked} onChange={(e) => set({ customerRef: valueOf(e) })}>
          <option value="">Choose a customer…</option>
          {options.customers.map((c) => (
            <option key={c.ref} value={c.ref}>
              {c.name} ({c.city})
            </option>
          ))}
        </select>
      </label>
      {options.totalCustomers > options.customers.length && (
        <p className="note">
          Showing {options.customers.length} of {options.totalCustomers} customers. Ask in chat to order for another.
        </p>
      )}

      <fieldset disabled={locked}>
        <legend>Products</legend>
        {state.lines.map((line, i) => (
          <div className="line" key={i}>
            <select
              aria-label={`Product, line ${i + 1}`}
              value={line.product}
              onChange={(e) => set({ lines: state.lines.map((l, j) => (j === i ? { ...l, product: valueOf(e) } : l)) })}
            >
              <option value="">Choose a product…</option>
              {options.products.map((p) => (
                <option key={p.name} value={p.name} disabled={p.ambiguous}>
                  {p.name} · {formatMoney(p.listPrice)}
                  {p.ambiguous ? " (shared name, can't choose)" : ""}
                </option>
              ))}
            </select>
            <input
              aria-label={`Quantity, line ${i + 1}`}
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_QUANTITY}
              step={1}
              value={line.quantity}
              onChange={(e) => set({ lines: state.lines.map((l, j) => (j === i ? { ...l, quantity: valueOf(e) } : l)) })}
            />
            <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => onChange(removeLine(state, i))}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" disabled={state.lines.length >= MAX_LINES} onClick={() => onChange(addLine(state))}>
          Add a product
        </button>
        {options.totalProducts > options.products.length && (
          <p className="note">
            Showing {options.products.length} of {options.totalProducts} products. Ask in chat for another.
          </p>
        )}
      </fieldset>

      <label className="field">
        <span>Order date</span>
        <input type="date" value={state.date} max={options.today} disabled={locked} onChange={(e) => set({ date: valueOf(e) })} />
      </label>

      <p className="total">
        Estimated total {estimateTotal(state, options)} <span className="note">({plural(state.lines.length, "line")}; the saved price is set by the server)</span>
      </p>

      {errors.length > 0 && (
        <ul className="problems" aria-live="polite">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      {message && (
        <p role="alert" className="error">
          {message}
        </p>
      )}
      <button type="submit" className="primary" disabled={locked || errors.length > 0}>
        {submit === "saving" ? "Recording…" : "Record order"}
      </button>
      <p className="note">Nothing is saved until you click Record order.</p>
    </form>
  );
}
