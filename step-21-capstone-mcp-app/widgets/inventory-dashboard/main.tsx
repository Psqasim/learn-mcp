// The inventory dashboard: the result of show_inventory_dashboard.
import { createRoot } from "react-dom/client";
import { formatMoney, plural } from "../shared/format";
import { isObject, list, num, Status, str, useToolApp } from "../shared/app";
import { BarList, KpiCard, Panel } from "../shared/ui";
import "../shared/base.css";
import "../shared/ui.css";

interface Group { orders: number; value: string }
interface Data {
  currency: string; products: number; stockValue: string; lowStock: number; outOfStock: number; days: number;
  draft: Group; approved: Group; movers: { name: string; unitsSold: number }[];
}

const group = (v: unknown): Group => (isObject(v) ? { orders: num(v.orders), value: str(v.value, "0") } : { orders: 0, value: "0" });

function parse(s: unknown): Data | null {
  if (!isObject(s) || typeof s.stockValue !== "string") return null;
  return {
    currency: str(s.currency), products: num(s.products), stockValue: s.stockValue, lowStock: num(s.lowStock), outOfStock: num(s.outOfStock),
    days: num(s.days, 30), draft: group(s.draftOrders), approved: group(s.approvedOrders),
    movers: list(s.topMovers).flatMap((m) => (isObject(m) ? [{ name: str(m.name), unitsSold: num(m.unitsSold) }] : [])),
  };
}

function Dashboard() {
  const { view } = useToolApp("stockroom-inventory-dashboard", parse);
  if (view.kind !== "data") return <Status view={view} />;
  const d = view.data;
  const top = Math.max(1, ...d.movers.map((m) => m.unitsSold));
  return (
    <div className="dashboard">
      <div className="kpis">
        <KpiCard label="Stock value" value={`${formatMoney(d.stockValue)} ${d.currency}`} hint={plural(d.products, "product")} />
        <KpiCard label="Low stock" value={String(d.lowStock)} hint={d.lowStock > 0 ? "needs a look" : "all good"} tone={d.lowStock > 0 ? "down" : "up"} />
        <KpiCard label="Out of stock" value={String(d.outOfStock)} tone={d.outOfStock > 0 ? "down" : "up"} />
        <KpiCard label="Open orders" value={String(d.draft.orders + d.approved.orders)} hint={`${plural(d.draft.orders, "draft")}, ${d.approved.orders} approved`} />
      </div>
      <Panel title={`Best sellers, last ${d.days} days`} note={`Open order value: ${formatMoney(d.approved.value)} approved, ${formatMoney(d.draft.value)} draft ${d.currency}.`}>
        {d.movers.length === 0 ? (
          <p className="note">No sales recorded in this period.</p>
        ) : (
          <BarList rows={d.movers.map((m) => ({ label: m.name, value: `${m.unitsSold} units`, share: m.unitsSold / top }))} />
        )}
      </Panel>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Dashboard />);
