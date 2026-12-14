import { z } from "zod";
import type { MemberIdentity } from "./company";
import { recordId } from "./order-ui-data";
import { tenantEnvelope, type TenantEnvelope } from "./tenant";
import type { ForTenant } from "./tenant-db";

export const reportYear = z.number().int().min(2000).max(2100);
export const reportReference = recordId;
export const reportId = z.uuid();
export const reportRun = z.strictObject({ ...tenantEnvelope.shape, year: reportYear });
export const reportApproval = z.strictObject({ ...tenantEnvelope.shape, runId: reportId });
export type ReportRun = z.infer<typeof reportRun>;
export type ReportApproval = z.infer<typeof reportApproval>;
export const reportState = z.enum(["queued", "reading", "waiting", "published", "refused", "expired", "failed"]);
export type ReportState = z.infer<typeof reportState>;
const group = z.object({ key: z.string(), units: z.number().int().nonnegative(), revenue: z.string() });
export const reportSummary = z.object({
  year: reportYear, currency: z.literal("PKR"), orders: z.number().int().nonnegative(), units: z.number().int().nonnegative(),
  revenue: z.string(), months: z.array(group).max(12), products: z.array(group).max(10), customers: z.array(group).max(10),
});
type Summary = z.infer<typeof reportSummary>;

type Order = { sold_on: string; order_id: string; customer_id: string; lines: { product: string; units: number; cents: string }[] };
type Total = { units: number; cents: bigint };
const pageSize = 200;
const maxOrders = 10_000;

export class ReportRangeError extends Error {}

function add(groups: Map<string, Total>, key: string, units: number, cents: bigint) {
  const previous = groups.get(key) ?? { units: 0, cents: 0n };
  groups.set(key, { units: previous.units + units, cents: previous.cents + cents });
}

function amount(cents: bigint) {
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

function groupsForOutput(groups: Map<string, Total>, ranking: "key" | "revenue", limit: number) {
  return [...groups].sort(([keyA, a], [keyB, b]) => {
    if (ranking === "revenue" && a.cents !== b.cents) return a.cents > b.cents ? -1 : 1;
    return keyA.localeCompare(keyB);
  }).slice(0, limit).map(([key, total]) => ({ key, revenue: amount(total.cents), units: total.units }));
}

export async function compileReport(forTenant: ForTenant, orgId: string, year: number): Promise<Summary> {
  return forTenant(async db => {
    const months = new Map<string, Total>();
    const products = new Map<string, Total>();
    const customers = new Map<string, Total>();
    let cursor: [string, string] | null = null;
    let orders = 0;
    let units = 0;
    let cents = 0n;
    for (;;) {
      const page: { rows: Order[] } = await db.query<Order>(`WITH page AS (
        SELECT org_id, order_id, sold_on, customer_id FROM sales.orders
        WHERE org_id = $1 AND sold_on >= make_date($2, 1, 1) AND sold_on < make_date($2 + 1, 1, 1)
          AND ($3::date IS NULL OR (sold_on, order_id) > ($3, $4::text))
        ORDER BY sold_on, order_id LIMIT $5
      ) SELECT to_char(p.sold_on, 'YYYY-MM-DD') AS sold_on, p.order_id, p.customer_id,
        COALESCE(jsonb_agg(jsonb_build_object('product', i.product_id, 'units', i.quantity,
          'cents', (i.quantity * i.unit_price * 100)::bigint::text) ORDER BY i.line_no)
          FILTER (WHERE i.line_no IS NOT NULL), '[]'::jsonb) AS lines
      FROM page p LEFT JOIN sales.order_items i USING (org_id, order_id)
      GROUP BY p.sold_on, p.order_id, p.customer_id ORDER BY p.sold_on, p.order_id`,
      [orgId, year, cursor?.[0] ?? null, cursor?.[1] ?? null, pageSize]);
      const rows = page.rows;
      orders += rows.length;
      if (orders > maxOrders) throw new ReportRangeError(`A yearly report supports up to ${maxOrders.toLocaleString("en-US")} orders.`);
      for (const order of rows) {
        for (const line of order.lines) {
          const value = BigInt(line.cents);
          units += line.units;
          cents += value;
          add(months, order.sold_on.slice(0, 7), line.units, value);
          add(products, line.product, line.units, value);
          add(customers, order.customer_id, line.units, value);
        }
      }
      if (rows.length < pageSize) break;
      const last: Order = rows[rows.length - 1];
      cursor = [last.sold_on, last.order_id];
    }
    return reportSummary.parse({ year, currency: "PKR", orders, units, revenue: amount(cents),
      months: groupsForOutput(months, "key", 12), products: groupsForOutput(products, "revenue", 10), customers: groupsForOutput(customers, "revenue", 10) });
  }, "snapshot");
}

export async function createReportRecord(forTenant: ForTenant, actor: MemberIdentity, year: number, reference: string) {
  return forTenant(async db => {
    const runId = crypto.randomUUID();
    const { rows } = await db.query<{ run_id: string }>(`INSERT INTO sales.reports (org_id, run_id, user_id, report_year, reference)
      VALUES ($1, $2, $3, $4, $5) ON CONFLICT (org_id, user_id, report_year, reference) DO NOTHING RETURNING run_id`,
    [actor.orgId, runId, actor.userId, year, reference]);
    if (rows.length) return runId;
    const { rows: [previous] } = await db.query<{ run_id: string }>(`SELECT run_id FROM sales.reports
      WHERE org_id = $1 AND user_id = $2 AND report_year = $3 AND reference = $4`, [actor.orgId, actor.userId, year, reference]);
    return previous.run_id;
  }, "write");
}

export async function setReportState(forTenant: ForTenant, run: TenantEnvelope, state: ReportState, reason: string | null = null, summary?: Summary) {
  return forTenant(async db => {
    const { rowCount } = await db.query(`UPDATE sales.reports SET state = $4, reason = $5, summary = COALESCE($6, summary)
      WHERE org_id = $1 AND user_id = $2 AND run_id = $3 AND state IN ('queued', 'reading', 'waiting')`,
    [run.orgId, run.userId, run.requestId, state, reason, summary ? JSON.stringify(summary) : null]);
    return rowCount === 1;
  }, "write");
}

export async function finishReport(forTenant: ForTenant, run: ReportRun, approval: ReportApproval, membership: (userId: string, orgId: string) => Promise<MemberIdentity | null>) {
  if (approval.orgId !== run.orgId || approval.runId !== run.requestId) throw new Error("Approval does not match this report.");
  return forTenant(async db => {
    const { rows } = await db.query(`SELECT run_id FROM sales.reports
      WHERE org_id = $1 AND user_id = $2 AND run_id = $3 AND state = 'waiting' FOR UPDATE`, [run.orgId, run.userId, run.requestId]);
    if (!rows.length) return;
    const [starter, approver] = await Promise.all([membership(run.userId, run.orgId), membership(approval.userId, run.orgId)]);
    const reason = !starter ? "The starter is no longer a company member."
      : approver?.role !== "admin" ? "The approver is no longer a company admin." : null;
    await db.query(`UPDATE sales.reports SET state = $4, reason = $5, approver_id = $6
      WHERE org_id = $1 AND user_id = $2 AND run_id = $3`,
    [run.orgId, run.userId, run.requestId, reason ? "refused" : "published", reason, approval.userId]);
  }, "write");
}
