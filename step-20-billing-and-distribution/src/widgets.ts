import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { widgetScript, widgetStyles } from "./generated/widget-html";
import { formWidgetUri, orderWidgetUri, salesWidgetUri } from "./order-ui-data";
import { readOnly, success } from "./sales-tools";
import { taskWidgetUri } from "./report-tasks";
import { kpiWidgetUri } from "./dashboard-data";
import { planWidgetUri } from "./plan-ui-data";

export function registerWidgets(server: McpServer) {
  const resources = [
    { name: "Orders table", uri: orderWidgetUri, view: "orders" },
    { name: "Sales chart", uri: salesWidgetUri, view: "sales" },
    { name: "Order form", uri: formWidgetUri, view: "form" },
    { name: "Report status", uri: taskWidgetUri, view: "task" },
    { name: "Sales KPI cards", uri: kpiWidgetUri, view: "kpis" },
    { name: "Company plan and usage", uri: planWidgetUri, view: "plan" },
  ];
  for (const { name, uri, view } of resources) {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Stockroom</title><style>${widgetStyles}</style></head><body data-view="${view}"><div id="root"></div><script>${widgetScript}</script></body></html>`;
    registerAppResource(server, name, uri, {}, async () => ({ contents: [{
      uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta: { ui: { prefersBorder: true } },
    }] }));
  }
  registerAppTool(server, "open_order_form", {
    title: "Open an order form",
    description: "Let the user enter and confirm the customer, date, reference, and quantities in an order form before saving anything.",
    inputSchema: z.strictObject({}), outputSchema: z.object({ formReady: z.literal(true) }), annotations: readOnly,
    _meta: { ui: { resourceUri: formWidgetUri } },
  }, async () => success("The order form is ready. You can also provide the order details in chat.", { formReady: true as const }));
}
