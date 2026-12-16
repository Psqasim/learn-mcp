// The purchase order card: the result of get_purchase_order (and of create,
// approve, receive and cancel, which return the same shape).
import { createRoot } from "react-dom/client";
import { formatMoney } from "../shared/format";
import { isObject, list, num, Status, str, useToolApp } from "../shared/app";
import { DataTable, Panel } from "../shared/ui";
import "../shared/base.css";
import "../shared/ui.css";

interface Line { sku: string; name: string; quantity: number; unitCost: string; lineTotal: string }
interface Data { poNumber: string; status: string; supplier: string; leadTimeDays: number; total: string; currency: string; note: string; lines: Line[] }

function parse(s: unknown): Data | null {
  if (!isObject(s) || !isObject(s.purchaseOrder)) return null;
  const po = s.purchaseOrder;
  return {
    poNumber: str(po.poNumber),
    status: str(po.status),
    supplier: str(po.supplier),
    leadTimeDays: num(po.leadTimeDays),
    total: str(po.total, "0"),
    currency: str(s.currency),
    note: str(po.note),
    lines: list(po.lines).flatMap((l) =>
      isObject(l) ? [{ sku: str(l.sku), name: str(l.name), quantity: num(l.quantity), unitCost: str(l.unitCost), lineTotal: str(l.lineTotal) }] : [],
    ),
  };
}

const STATUS_TEXT: Record<string, string> = {
  draft: "Draft: waiting for a manager to approve",
  approved: "Approved: ready to send to the supplier",
  received: "Received: the stock was updated",
  cancelled: "Cancelled",
};

function PoCard() {
  const { view } = useToolApp("stockroom-po-card", parse);
  if (view.kind !== "data") return <Status view={view} />;
  const po = view.data;
  return (
    <Panel title={`${po.poNumber} to ${po.supplier}`} note={`${STATUS_TEXT[po.status] ?? po.status}. Delivery takes about ${po.leadTimeDays} days.`}>
      <DataTable
        columns={[
          { key: "product", title: "Product" },
          { key: "quantity", title: "Qty", align: "right" },
          { key: "unit", title: "Unit cost", align: "right" },
          { key: "total", title: "Total", align: "right" },
        ]}
        rows={po.lines.map((l) => ({
          product: `${l.name} (${l.sku})`,
          quantity: String(l.quantity),
          unit: formatMoney(l.unitCost),
          total: formatMoney(l.lineTotal),
        }))}
      />
      <p>
        <strong>
          Total {formatMoney(po.total)} {po.currency}
        </strong>
      </p>
      {po.note && <p className="note">Note: {po.note}</p>}
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(<PoCard />);
