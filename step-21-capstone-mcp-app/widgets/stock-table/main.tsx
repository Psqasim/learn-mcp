// The stock table: the result of get_stock_levels. Low products are marked with
// words as well as colour, so the mark survives a theme or a colour-blind reader.
import { createRoot } from "react-dom/client";
import { isObject, list, num, Status, str, useToolApp } from "../shared/app";
import { Panel, DataTable } from "../shared/ui";
import "../shared/base.css";
import "../shared/ui.css";

interface Level { sku: string; name: string; supplier: string; onHand: number; onOrder: number; reorderPoint: number; low: boolean }
interface Data { levels: Level[]; hasMore: boolean }

function parse(s: unknown): Data | null {
  if (!isObject(s) || !Array.isArray(s.levels)) return null;
  const levels = list(s.levels).flatMap((l) =>
    isObject(l)
      ? [{ sku: str(l.sku), name: str(l.name), supplier: str(l.supplier), onHand: num(l.onHand), onOrder: num(l.onOrder), reorderPoint: num(l.reorderPoint), low: l.low === true }]
      : [],
  );
  return { levels, hasMore: s.hasMore === true };
}

function StockTable() {
  const { view } = useToolApp("stockroom-stock-table", parse);
  if (view.kind !== "data") return <Status view={view} />;
  const { levels, hasMore } = view.data;
  const low = levels.filter((l) => l.low).length;
  return (
    <Panel title="Stock levels" note={`${levels.length} products shown, ${low} low${hasMore ? ". More are available: ask for the next page." : "."}`}>
      <DataTable
        columns={[
          { key: "name", title: "Product" },
          { key: "supplier", title: "Supplier" },
          { key: "onHand", title: "On hand", align: "right" },
          { key: "onOrder", title: "On order", align: "right" },
          { key: "reorder", title: "Reorder at", align: "right" },
          { key: "status", title: "Status" },
        ]}
        rows={levels.map((l) => ({
          name: `${l.name} (${l.sku})`,
          supplier: l.supplier,
          onHand: String(l.onHand),
          onOrder: String(l.onOrder),
          reorder: String(l.reorderPoint),
          status: l.low ? (l.onHand <= 0 ? "OUT" : "LOW") : "OK",
        }))}
      />
    </Panel>
  );
}

createRoot(document.getElementById("root")!).render(<StockTable />);
