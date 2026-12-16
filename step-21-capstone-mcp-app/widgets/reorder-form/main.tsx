// The reorder form: the result of suggest_reorders, with a quantity to adjust on
// each line and one button per supplier. The button calls the same
// create_purchase_order tool the model can call, through the host: the host
// signs in, the widget never sees a token, and the server decides the company
// and the prices. The order is a DRAFT: a manager approves it later.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { formatMoney, resultText } from "../shared/format";
import { Field, FormProblems, SubmitButton } from "../shared/form";
import { isObject, list, num, Status, str, useToolApp } from "../shared/app";
import { Panel } from "../shared/ui";
import "../shared/base.css";
import "../shared/ui.css";
import "../shared/form.css";

interface Line { sku: string; name: string; onHand: number; onOrder: number; suggestedQty: number; unitCost: string }
interface Group { supplier: string; leadTimeDays: number; lines: Line[] }
interface Data { currency: string; canCreateOrders: boolean; groups: Group[] }

function parse(s: unknown): Data | null {
  if (!isObject(s) || !Array.isArray(s.groups)) return null;
  return {
    currency: str(s.currency),
    canCreateOrders: s.canCreateOrders === true,
    groups: list(s.groups).flatMap((g) =>
      isObject(g)
        ? [{
            supplier: str(g.supplier), leadTimeDays: num(g.leadTimeDays),
            lines: list(g.lines).flatMap((l) =>
              isObject(l) ? [{ sku: str(l.sku), name: str(l.name), onHand: num(l.onHand), onOrder: num(l.onOrder), suggestedQty: num(l.suggestedQty), unitCost: str(l.unitCost) }] : [],
            ),
          }]
        : [],
    ),
  };
}

type Sent = { state: "idle" } | { state: "saving" } | { state: "done"; text: string } | { state: "error"; text: string };

function SupplierForm({ group, currency, canOrder, call }: { group: Group; currency: string; canOrder: boolean; call: (supplier: string, lines: { sku: string; quantity: number }[]) => Promise<string | null> }) {
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(group.lines.map((l) => [l.sku, String(l.suggestedQty)])));
  const [sent, setSent] = useState<Sent>({ state: "idle" });
  const chosen = group.lines.map((l) => ({ sku: l.sku, quantity: Number(qty[l.sku]), unitCost: l.unitCost }));
  const problems = chosen.some((l) => !Number.isInteger(l.quantity) || l.quantity < 0 || l.quantity > 1_000_000) ? ["Quantities must be whole numbers from 0 up."] : [];
  const lines = chosen.filter((l) => l.quantity > 0);
  if (lines.length === 0 && problems.length === 0) problems.push("Give at least one line a quantity.");
  const total = lines.reduce((sum, l) => sum + l.quantity * Math.round(Number(l.unitCost) * 100), 0) / 100;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (sent.state === "saving" || sent.state === "done" || problems.length > 0) return;
    setSent({ state: "saving" });
    try {
      const failure = await call(group.supplier, lines.map(({ sku, quantity }) => ({ sku, quantity })));
      setSent(failure ? { state: "error", text: failure } : { state: "done", text: "Draft purchase order created. A manager must approve it." });
    } catch {
      setSent({ state: "error", text: "No answer came back, so it isn't known whether the draft was created. Check list_purchase_orders before trying again." });
    }
  }

  const locked = sent.state === "saving" || sent.state === "done";
  return (
    <form onSubmit={submit}>
      <Panel title={group.supplier} note={`Delivery takes about ${group.leadTimeDays} days.`}>
        {group.lines.map((l) => (
          <Field key={l.sku} label={`${l.name} (${l.sku}): ${l.onHand} on hand, ${l.onOrder} on order, ${formatMoney(l.unitCost)} each`}>
            <input type="number" min={0} step={1} value={qty[l.sku] ?? ""} disabled={locked} onChange={(e) => setQty({ ...qty, [l.sku]: e.target.value })} />
          </Field>
        ))}
        <p>
          <strong>Estimated total {total.toFixed(2)} {currency}</strong>
        </p>
        <FormProblems problems={problems} message={sent.state === "error" ? sent.text : null} />
        {sent.state === "done" && <p role="status">{sent.text}</p>}
        {canOrder ? (
          <SubmitButton disabled={locked || problems.length > 0}>{sent.state === "saving" ? "Creating…" : "Create draft order"}</SubmitButton>
        ) : (
          <p className="note">Purchase orders are not in this company's plan. Order from the supplier directly, or upgrade the plan.</p>
        )}
      </Panel>
    </form>
  );
}

function ReorderForm() {
  const { view, app } = useToolApp("stockroom-reorder-form", parse);
  if (view.kind !== "data") return <Status view={view} />;
  const { groups, currency, canCreateOrders } = view.data;
  if (groups.length === 0) return <p className="note">Nothing needs reordering right now.</p>;
  // Null on success, the server's own words when it said no.
  const call = async (supplier: string, lines: { sku: string; quantity: number }[]) => {
    if (!app.current) return "This screen is not connected to the chat.";
    const result = await app.current.callServerTool({ name: "create_purchase_order", arguments: { supplier, lines } });
    return result.isError ? resultText(result) || "The order was not created." : null;
  };
  return (
    <>
      {groups.map((g) => (
        <SupplierForm key={g.supplier} group={g} currency={currency} canOrder={canCreateOrders} call={call} />
      ))}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<ReorderForm />);
