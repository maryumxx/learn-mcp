import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { createOutput, listOutput, orderInput, summaryOutput } from "../src/order-ui-data";
import type { statusOutput } from "../src/report-ui-data";
import type { kpiOutput } from "../src/dashboard-data";
import type { planSummary } from "../src/plan-ui-data";
import { Metrics, Panel } from "./components";
import type { z } from "zod";

const view = document.body.dataset.view;

const app = new App({ name: "Stockroom " + view, version: "1.0.0" }, {}, { autoResize: true });
const mount = document.getElementById("root");
if (!mount) throw new Error("Widget root unavailable");
const root = createRoot(mount);
const pkr = new Intl.NumberFormat(undefined, { style: "currency", currency: "PKR" });
let toolArguments: Record<string, unknown> = {};

type ToolResult = Awaited<ReturnType<App["callServerTool"]>>;
type OrdersData = z.infer<typeof listOutput>;
type SalesData = z.infer<typeof summaryOutput>;
type SavedOrder = z.infer<typeof createOutput>;
type ReportStatus = z.infer<typeof statusOutput>;
type KpiData = z.infer<typeof kpiOutput>;
type Plan = z.infer<typeof planSummary>;

function ordersData(value: unknown): value is OrdersData {
  return typeof value === "object" && value !== null && "orders" in value && Array.isArray(value.orders)
    && "nextCursor" in value && (value.nextCursor === null || typeof value.nextCursor === "string");
}

function salesData(value: unknown): value is SalesData {
  return typeof value === "object" && value !== null && "rows" in value && Array.isArray(value.rows)
    && "groupBy" in value && (value.groupBy === "customer" || value.groupBy === "month" || value.groupBy === "product");
}

function errorText(result: ToolResult) {
  const content = result.content?.find(part => part.type === "text");
  return content?.type === "text" ? content.text.split("\n")[0] : "Stockroom could not complete the request.";
}

function Orders({ initial }: { initial: OrdersData }) {
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function next() {
    if (!data.nextCursor || loading) return;
    setLoading(true);
    setError("");
    try {
      const result = await app.callServerTool({ name: "list_orders", arguments: { ...toolArguments, cursor: data.nextCursor } });
      if (result.isError) throw new Error(errorText(result));
      if (!ordersData(result.structuredContent)) throw new Error("Order data is unavailable.");
      setData(result.structuredContent);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not load the next page.");
    } finally {
      setLoading(false);
    }
  }

  return <Panel id="orders-title" title="Orders" detail={`${data.orders.length} shown`}>
    {data.orders.length > 0 ? <div className="table-wrap"><table>
      <thead><tr><th scope="col">Order</th><th scope="col">Date</th><th scope="col">Customer</th><th scope="col">Units</th><th scope="col">Revenue</th></tr></thead>
      <tbody>{data.orders.map(order => <tr key={order.orderId}>
        <th scope="row">{order.orderId}</th><td>{order.soldOn}</td><td>{order.customer}</td><td>{order.units}</td><td>{pkr.format(Number(order.revenue))}</td>
      </tr>)}</tbody>
    </table></div> : <p className="muted">No matching orders.</p>}
    <div className="actions">
      {data.nextCursor && <button type="button" disabled={loading} onClick={() => void next()}>{loading ? "Loading…" : "Next page"}</button>}
      {error && <p role="alert">{error}</p>}
    </div>
  </Panel>;
}

function Sales({ payload }: { payload: SalesData }) {
  const data = payload.rows.flatMap(row => {
    const label = row[payload.groupBy];
    const value = Number(row.revenue);
    return typeof label === "string" && Number.isFinite(value) && value >= 0 ? [{ label, value }] : [];
  });
  const max = Math.max(1, ...data.map(row => row.value));
  return <Panel id="sales-title" title={`Revenue by ${payload.groupBy}`} detail="PKR">
    {data.length ? <ol className="series" aria-label="Revenue by category">{data.map(({ label, value }, index) => (
      <li key={`${label}-${index}`}>
        <span className="bucket">{label}</span>
        <span className="track" aria-hidden="true"><span className="bar" style={{ width: `${100 * value / max}%` }} /></span>
        <strong>{pkr.format(value)}</strong>
      </li>
    ))}</ol> : <p className="muted">No sales in this period.</p>}
  </Panel>;
}

function salesKpiData(value: unknown): value is KpiData {
  return typeof value === "object" && value !== null && "revenue" in value && typeof value.revenue === "string"
    && "orders" in value && typeof value.orders === "number" && "units" in value && typeof value.units === "number"
    && "customers" in value && typeof value.customers === "number" && "averageOrder" in value && typeof value.averageOrder === "string";
}

function SalesKpis({ data }: { data: KpiData }) {
  const period = data.from && data.to ? `${data.from} to ${data.to}` : data.from ? `Since ${data.from}` : data.to ? `Through ${data.to}` : "All dates";
  return <Panel id="kpis-title" title="Sales overview" detail={period}>
    <Metrics items={[
      { label: "Revenue", value: pkr.format(Number(data.revenue)) },
      { label: "Orders", value: data.orders.toLocaleString() },
      { label: "Units", value: data.units.toLocaleString() },
      { label: "Customers", value: data.customers.toLocaleString() },
      { label: "Average order", value: pkr.format(Number(data.averageOrder)) },
    ]} />
  </Panel>;
}

function planData(value: unknown): value is Plan {
  return typeof value === "object" && value !== null && "plan" in value && typeof value.plan === "string" && "used" in value
    && typeof value.used === "number" && "monthlyUnits" in value && typeof value.monthlyUnits === "number" && "month" in value
    && typeof value.month === "string" && "upgradeUrl" in value && typeof value.upgradeUrl === "string";
}

function CompanyPlan({ data }: { data: Plan }) {
  const [problem, setProblem] = useState("");
  return <Panel id="plan-title" title="Company plan" detail={data.month}>
    <Metrics items={[{ label: "Plan", value: data.plan[0].toUpperCase() + data.plan.slice(1) },
      { label: "Monthly usage", value: `${data.used.toLocaleString()} / ${data.monthlyUnits.toLocaleString()}` }]} />
    {data.canUpgrade && <div className="actions"><button type="button" onClick={() => {
      void app.openLink({ url: data.upgradeUrl }).catch(() => setProblem("Ask your company admin about test Checkout."));
    }}>View upgrade options</button></div>}
    {problem && <p role="alert">{problem}</p>}
  </Panel>;
}

type Item = { key: string; productId: string; quantity: string };
function emptyItem(): Item {
  return { key: crypto.randomUUID(), productId: "", quantity: "1" };
}

function OrderForm({ ready }: { ready: boolean }) {
  const [items, setItems] = useState<Item[]>(() => [emptyItem()]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<SavedOrder | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !ready) return;
    const form = new FormData(event.currentTarget);
    const input: z.input<typeof orderInput> = {
      customerId: String(form.get("customerId") ?? "").trim(), soldOn: String(form.get("soldOn") ?? ""),
      reference: String(form.get("reference") ?? "").trim(),
      items: items.map(({ productId, quantity }) => ({ productId: productId.trim(), quantity: Number(quantity) })),
    };
    if (!input.customerId || !input.soldOn || !input.reference || input.items.some(item => !item.productId || !Number.isInteger(item.quantity))) {
      setError("Check the customer ID, date, reference, product IDs, and quantities.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const result = await app.callServerTool({ name: "create_order", arguments: input });
      if (result.isError) throw new Error(errorText(result));
      const receipt = result.structuredContent as SavedOrder | undefined;
      if (!receipt?.order?.orderId) throw new Error("The order receipt was unavailable. Use the same reference to retry.");
      setSaved(receipt);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the order. Retry with the same reference.");
    } finally {
      setSaving(false);
    }
  }

  function updateItem(key: string, field: "productId" | "quantity", value: string) {
    setItems(existing => existing.map(item => item.key === key ? { ...item, [field]: value } : item));
  }

  return <Panel id="form-title" title="New order">
    {saved ? <div role="status"><h2>{saved.reused ? "Already saved" : "Order saved"}</h2>
      <p>{saved.order.orderId} · {pkr.format(Number(saved.order.revenue))}</p>
    </div> : <form onSubmit={event => void submit(event)}>
      <fieldset disabled={saving || !ready}>
        <div className="order-fields">
          <label>Customer ID<input name="customerId" required maxLength={80} placeholder="C001" /></label>
          <label>Sale date<input name="soldOn" type="date" required /></label>
          <label>Order reference<input name="reference" required maxLength={80} /></label>
        </div>
        <h2>Items</h2>
        {items.map((item, index) => <div className="line-fields" key={item.key}>
          <label>Product ID<input aria-label={`Product ${index + 1} ID`} required maxLength={80} placeholder="P001" value={item.productId} onChange={event => updateItem(item.key, "productId", event.target.value)} /></label>
          <label>Quantity<input aria-label={`Product ${index + 1} quantity`} type="number" min={1} max={10000} required value={item.quantity} onChange={event => updateItem(item.key, "quantity", event.target.value)} /></label>
          {items.length > 1 && <button type="button" className="secondary" aria-label={`Remove item ${index + 1}`} onClick={() => setItems(current => current.filter(line => line.key !== item.key))}>Remove</button>}
        </div>)}
        <div className="actions">
          <button type="button" className="secondary" disabled={items.length >= 30} onClick={() => setItems(current => [...current, emptyItem()])}>Add item</button>
          <button type="submit">{saving ? "Saving…" : "Save order"}</button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>}
  </Panel>;
}

function updateTheme() {
  document.documentElement.dataset.theme = app.getHostContext()?.theme ?? "system";
}

function reportRunId(value: unknown) {
  return typeof value === "object" && value !== null && "runId" in value && typeof value.runId === "string" ? value.runId : null;
}

function reportStatus(value: unknown): value is ReportStatus {
  return Boolean(reportRunId(value)) && typeof value === "object" && value !== null && "year" in value && "state" in value && "report" in value;
}

function TaskStatus({ runId, initial }: { runId: string; initial: ReportStatus | null }) {
  const [status, setStatus] = useState(initial);
  const [error, setError] = useState("");
  const pending = !status || ["queued", "reading", "waiting", "size_confirmation"].includes(status.state);
  useEffect(() => {
    if (!pending) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const result = await app.callServerTool({ name: "get_report_status", arguments: { runId } });
        if (!active) return;
        if (result.isError || !reportStatus(result.structuredContent)) throw new Error(errorText(result));
        setStatus(result.structuredContent);
        setError("");
        if (!["queued", "reading", "waiting", "size_confirmation"].includes(result.structuredContent.state)) return;
      } catch (failure) {
        if (!active) return;
        setError(failure instanceof Error ? failure.message : "Could not read report status.");
      }
      timer = setTimeout(update, 4_000);
    }
    timer = setTimeout(update, initial ? 4_000 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [runId, initial, pending]);
  const report = status?.report;
  const message = status?.reason ?? (status?.state === "waiting" ? "Waiting for company approval" : status?.state?.replaceAll("_", " ") ?? "Loading");
  return <Panel id="report-title" title={status ? `Sales report ${status.year}` : "Sales report"}>
    <p role="status">{message}</p>
    {error && <p role="alert">{error}</p>}
    {report && <Metrics items={[
      { label: "Revenue", value: pkr.format(Number(report.revenue)) },
      { label: "Orders", value: report.orders.toLocaleString() },
      { label: "Units", value: report.units.toLocaleString() },
    ]} />}
  </Panel>;
}

app.ontoolinput = event => { toolArguments = event.arguments ?? {}; };
app.ontoolresult = result => {
  if (result.isError) { root.render(<p role="alert">{errorText(result)}</p>); return; }
  const payload = result.structuredContent;
  if (view === "orders") {
    if (ordersData(payload)) root.render(<Orders initial={payload} />);
    else root.render(<p role="alert">Order data is unavailable.</p>);
  } else if (view === "sales") {
    if (salesData(payload)) root.render(<Sales payload={payload} />);
    else root.render(<p role="alert">Sales data is unavailable.</p>);
  } else if (view === "task") {
    const runId = reportRunId(payload) ?? reportRunId(toolArguments);
    if (runId) root.render(<TaskStatus key={runId} runId={runId} initial={reportStatus(payload) ? payload : null} />);
    else root.render(<p role="status">Use the report status tool to open a saved report.</p>);
  } else if (view === "kpis") {
    if (salesKpiData(payload)) root.render(<SalesKpis data={payload} />);
    else root.render(<p role="alert">Sales metrics are unavailable.</p>);
  } else if (view === "plan") {
    if (planData(payload)) root.render(<CompanyPlan data={payload} />);
    else root.render(<p role="alert">Company plan details are unavailable.</p>);
  }
};
app.onhostcontextchanged = updateTheme;

root.render(view === "form" ? <OrderForm ready={false} /> : <p className="muted" role="status">Loading from Stockroom…</p>);
app.connect().then(() => {
  updateTheme();
  if (view === "form") root.render(<OrderForm ready />);
}).catch(() => root.render(<p role="alert">The Stockroom widget could not reach its host.</p>));
