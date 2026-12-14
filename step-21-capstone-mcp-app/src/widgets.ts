import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { widgetScript, widgetStyles } from "./generated/widget-html";
import { kpiUri, purchaseUri, reorderUri, stockUri } from "./inventory-ui-data";

export function registerWidgets(server: McpServer) {
  for (const { name, uri, view } of [
    { name: "Stock table", uri: stockUri, view: "stock" },
    { name: "Reorder form", uri: reorderUri, view: "reorder" },
    { name: "Purchase order card", uri: purchaseUri, view: "purchase" },
    { name: "Inventory KPIs", uri: kpiUri, view: "kpis" },
  ]) {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Stockroom Inventory</title><style>${widgetStyles}</style></head><body data-view="${view}"><div id="root"></div><script>${widgetScript}</script></body></html>`;
    registerAppResource(server, name, uri, {}, async () => ({ contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta: { ui: { prefersBorder: true } } }] }));
  }
}
