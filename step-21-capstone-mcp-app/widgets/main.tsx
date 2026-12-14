import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { z } from "zod";
import type { draftOutput, kpiOutput, purchaseOutput, stockOutput } from "../src/inventory-ui-data";
import { Metrics, Panel } from "./components";

type Stock = z.infer<typeof stockOutput>;
type DraftResult = z.infer<typeof draftOutput>;
type Purchase = z.infer<typeof purchaseOutput>;
type Kpis = z.infer<typeof kpiOutput>;
const mount = document.getElementById("root");
if (!mount) throw new Error("Stockroom Inventory widget root unavailable");
const root = createRoot(mount);
const view = document.body.dataset.view;
const app = new App({ name: "Stockroom Inventory", version: "1.0.0" }, {}, { autoResize: true });
const money = new Intl.NumberFormat(undefined, { style: "currency", currency: "PKR" });
let args: Record<string, unknown> = {};

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stock(value: unknown): value is Stock {
  return object(value) && Array.isArray(value.items) && (value.nextSku === null || typeof value.nextSku === "string");
}

function draft(value: unknown): value is DraftResult {
  return object(value) && (value.draft === null || (object(value.draft) && Array.isArray(value.draft.items)));
}

function purchase(value: unknown): value is Purchase {
  return object(value) && typeof value.orderId === "string" && typeof value.status === "string" && Array.isArray(value.items);
}

function kpis(value: unknown): value is Kpis {
  return object(value) && [value.products, value.lowStock, value.unitsOnHand, value.openOrders].every(item => typeof item === "number");
}

function StockTable({ initial }: { initial: Stock }) {
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function next() {
    if (!data.nextSku || busy) return;
    setBusy(true);
    setError("");
    try {
      const reply = await app.callServerTool({ name: "list_stock", arguments: { ...args, afterSku: data.nextSku } });
      if (reply.isError || !stock(reply.structuredContent)) throw new Error("Could not load more stock.");
      setData(reply.structuredContent);
    } catch { setError("Could not load more stock. Try again."); }
    finally { setBusy(false); }
  }
  return <Panel id="stock-title" title="Stock levels">
    {data.items.length ? <div className="table-wrap"><table><thead><tr><th>SKU</th><th>Product</th><th>On hand</th><th>Reorder at</th></tr></thead>
      <tbody>{data.items.map(item => <tr key={item.sku}>
        <th scope="row">{item.sku}</th><td>{item.name}</td><td className={item.onHand <= item.reorderPoint ? "stock-warning" : undefined}>{item.onHand}</td><td>{item.reorderPoint}</td>
      </tr>)}</tbody></table></div> : <p>No matching stock records.</p>}
    {data.nextSku && <div className="actions"><button type="button" disabled={busy} onClick={() => void next()}>{busy ? "Loading…" : "Next page"}</button></div>}
    {error && <p role="alert">{error}</p>}
  </Panel>;
}

function InventoryOverview({ data }: { data: Kpis }) {
  return <Panel id="inventory-title" title="Inventory overview"><Metrics items={[
    { label: "Products", value: data.products.toLocaleString() }, { label: "Low stock", value: data.lowStock.toLocaleString() },
    { label: "Units on hand", value: data.unitsOnHand.toLocaleString() }, { label: "Open orders", value: data.openOrders.toLocaleString() },
  ]} /></Panel>;
}

function PurchaseCard({ order }: { order: Purchase }) {
  return <Panel id="po-title" title={`Purchase order ${order.reference}`} detail={order.status}>
    <Metrics items={[{ label: "Supplier", value: order.supplierId }, { label: "Total", value: money.format(Number(order.total)) }]} />
    <div className="table-wrap purchase-detail"><table><caption>Order items</caption><thead><tr><th>SKU</th><th>Quantity</th><th>Unit cost</th></tr></thead>
      <tbody>{order.items.map(item => <tr key={item.sku}><th scope="row">{item.sku}</th><td>{item.quantity}</td><td>{money.format(Number(item.unitCost))}</td></tr>)}</tbody>
    </table></div>
  </Panel>;
}

function ReorderForm({ initial }: { initial: DraftResult }) {
  const [saved, setSaved] = useState(initial.draft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const supplierId = String(fields.get("supplierId") ?? "").trim();
    const sku = String(fields.get("sku") ?? "").trim();
    const quantity = Number(fields.get("quantity"));
    setBusy(true);
    setError("");
    try {
      const reply = await app.callServerTool({ name: "update_reorder_draft", arguments: { supplierId, items: [{ sku, quantity }] } });
      if (reply.isError || !draft(reply.structuredContent)) {
        const first = reply.content?.find(item => item.type === "text");
        throw new Error(first?.type === "text" ? first.text : "Could not save this item.");
      }
      setSaved(reply.structuredContent.draft);
      form.reset();
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not save this item."); }
    finally { setBusy(false); }
  }
  return <Panel id="reorder-title" title="Reorder draft" detail={saved?.reference}>
    <form onSubmit={event => void save(event)}>
      <fieldset disabled={busy} className="order-fields">
        <label>Supplier ID<input name="supplierId" required maxLength={60} defaultValue={saved?.supplierId} /></label>
        <label>Product SKU<input name="sku" required maxLength={60} /></label>
        <label>Quantity<input name="quantity" type="number" min={1} max={10000} required defaultValue="1" /></label>
        <button type="submit">{busy ? "Saving…" : "Save to draft"}</button>
      </fieldset>
    </form>
    {saved?.items.length ? <ul aria-label="Draft items">{saved.items.map(item => <li key={item.sku}>{item.sku} · {item.quantity}</li>)}</ul> : <p>No items in this draft.</p>}
    {saved && <p className="muted" role="status">A company manager can submit this draft in chat.</p>}
    {error && <p role="alert">{error}</p>}
  </Panel>;
}

function theme() { document.documentElement.dataset.theme = app.getHostContext()?.theme ?? "system"; }
app.onhostcontextchanged = theme;
app.ontoolinput = input => { args = input.arguments ?? {}; };
app.ontoolresult = result => {
  const data = result.structuredContent;
  if (view === "stock" && stock(data)) root.render(<StockTable initial={data} />);
  else if (view === "kpis" && kpis(data)) root.render(<InventoryOverview data={data} />);
  else if (view === "purchase" && purchase(data)) root.render(<PurchaseCard order={data} />);
  else if (view === "reorder" && draft(data)) root.render(<ReorderForm initial={data} />);
  else {
    const text = result.content?.find(item => item.type === "text");
    root.render(<p role="status">{text?.type === "text" ? text.text.split("\n")[0] : "Inventory data is unavailable."}</p>);
  }
};
root.render(<p role="status">Loading inventory…</p>);
app.connect().then(theme).catch(() => root.render(<p role="alert">The inventory widget could not reach its host.</p>));
