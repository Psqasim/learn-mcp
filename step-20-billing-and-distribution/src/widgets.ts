// The screens (MCP Apps widgets) this server offers, as MCP resources.
//
// A widget is an ordinary resource whose URI starts with ui:// and whose mime
// type says "this is an app". A tool points at its screen with
// _meta.ui.resourceUri; the host (Claude, ChatGPT) reads the resource, shows
// it in a sandboxed iframe and hands it the tool's result. A client with no
// screens ignores all of this and uses the tool's text, as before.
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { WIDGET_HTML, type WidgetName } from "./widgets.generated";

export const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
export const SALES_CHART_URI = "ui://stockroom/sales-chart.html";
export const ORDER_FORM_URI = "ui://stockroom/order-form-3.html";
export const TASK_STATUS_URI = "ui://stockroom/task-status.html";
export const DASHBOARD_URI = "ui://stockroom/dashboard.html";
export const PLAN_URI = "ui://stockroom/plan-status.html";

interface Widget {
  name: WidgetName;
  title: string;
  uri: string;
  description: string;
}

const WIDGETS: Widget[] = [
  {
    name: "orders-table",
    title: "Orders table",
    uri: ORDERS_TABLE_URI,
    description: "A table of the company's orders with their totals and a Load more button.",
  },
  {
    name: "sales-chart",
    title: "Sales chart",
    uri: SALES_CHART_URI,
    description: "Bars of sales by month, product or customer, with buttons to switch between them.",
  },
  {
    name: "order-form",
    title: "Order form",
    uri: ORDER_FORM_URI,
    description: "A form to record a new order: pick a customer and products, then Record order.",
  },
  {
    name: "dashboard",
    title: "Sales dashboard",
    uri: DASHBOARD_URI,
    description: "Panels of the company's sales for one period: key numbers, trend, top customers and products, recent orders, forecast.",
  },
  {
    name: "plan-status",
    title: "Plan and usage",
    uri: PLAN_URI,
    description: "The company's plan and how much of this month's limit is used.",
  },
  {
    name: "task-status",
    title: "Report status",
    uri: TASK_STATUS_URI,
    description: "The progress of a sales report being built, then its totals.",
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
        // default is exactly what it needs. prefersBorder asks the host to
        // frame the screen so it reads as one block in the conversation.
        _meta: { ui: { prefersBorder: true } },
      },
      async (uri) => ({
        contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: WIDGET_HTML[widget.name] }],
      }),
    );
  }
}
