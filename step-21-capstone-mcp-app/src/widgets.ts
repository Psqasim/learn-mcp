// The screens (MCP Apps widgets) this server offers, as MCP resources.
//
// A widget is an ordinary resource whose URI starts with ui:// and whose mime
// type says "this is an app". A tool points at its screen with
// _meta.ui.resourceUri; the host (Claude, ChatGPT) reads the resource, shows it
// in a sandboxed iframe and hands it the tool's result. A client with no
// screens ignores all of this and uses the tool's text.
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { WIDGET_HTML, type WidgetName } from "./widgets.generated";

export const STOCK_TABLE_URI = "ui://stockroom/stock-table.html";
export const REORDER_FORM_URI = "ui://stockroom/reorder-form.html";
export const PO_CARD_URI = "ui://stockroom/po-card.html";
export const DASHBOARD_URI = "ui://stockroom/inventory-dashboard.html";
export const PLAN_URI = "ui://stockroom/plan-status.html";

interface Widget {
  name: WidgetName;
  title: string;
  uri: string;
  description: string;
}

const WIDGETS: Widget[] = [
  {
    name: "stock-table",
    title: "Stock table",
    uri: STOCK_TABLE_URI,
    description: "A table of products with units on hand, on order and the reorder point, with low stock marked.",
  },
  {
    name: "reorder-form",
    title: "Reorder form",
    uri: REORDER_FORM_URI,
    description: "Suggested purchases grouped by supplier, with quantities to adjust and a button to create each draft order.",
  },
  {
    name: "po-card",
    title: "Purchase order card",
    uri: PO_CARD_URI,
    description: "One purchase order: supplier, status, lines and total.",
  },
  {
    name: "inventory-dashboard",
    title: "Inventory dashboard",
    uri: DASHBOARD_URI,
    description: "Key numbers: stock value, low and out-of-stock products, open purchase orders and best sellers.",
  },
  {
    name: "plan-status",
    title: "Plan and usage",
    uri: PLAN_URI,
    description: "The company's plan and how much of this month's limit is used.",
  },
];

export function registerWidgetResources(server: McpServer): void {
  for (const widget of WIDGETS) {
    registerAppResource(
      server,
      widget.title,
      widget.uri,
      {
        description: widget.description,
        // No csp field on purpose: the widget loads nothing from the network
        // (its script and styles are inside the page), so the host's strictest
        // default is exactly what it needs.
        _meta: { ui: { prefersBorder: true } },
      },
      async (uri) => ({
        contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: WIDGET_HTML[widget.name] }],
      }),
    );
  }
}
