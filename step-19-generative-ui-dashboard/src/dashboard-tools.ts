import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { kpiOutput, kpiWidgetUri } from "./dashboard-data";
import { dates, failure, readOnly, success } from "./sales-tools";
import type { ForTenant } from "./tenant-db";

export const salesKpiTool = "show_sales_kpis";

export async function salesKpis(forTenant: ForTenant, orgId: string, from?: string, to?: string) {
  const { rows } = await forTenant(db => db.query(`WITH order_totals AS (
    SELECT o.order_id, o.customer_id, coalesce(sum(i.quantity), 0) AS units,
      coalesce(sum(i.quantity * i.unit_price), 0) AS revenue
    FROM sales.orders o LEFT JOIN sales.order_items i USING (org_id, order_id)
    WHERE o.org_id = $1 AND ($2::date IS NULL OR o.sold_on >= $2) AND ($3::date IS NULL OR o.sold_on <= $3)
    GROUP BY o.order_id, o.customer_id
  ) SELECT count(*)::integer AS orders, count(DISTINCT customer_id)::integer AS customers,
    coalesce(sum(units), 0)::bigint::text AS units,
    round(coalesce(sum(revenue), 0), 2)::text AS revenue,
    round(coalesce(avg(revenue), 0), 2)::text AS "averageOrder" FROM order_totals`, [orgId, from ?? null, to ?? null]));
  return kpiOutput.parse({ ...rows[0], units: Number(rows[0].units), currency: "PKR", from: from ?? null, to: to ?? null });
}

export function registerDashboardTools(server: McpServer, forTenant: ForTenant, orgId: string) {
  server.registerTool(salesKpiTool, {
    title: "Show headline sales metrics",
    description: "Use a compact set of sales KPI cards for a period overview: total revenue, orders, units, customers and average order value. Use a sales chart when the user asks to break figures down by month, customer or product.",
    inputSchema: z.strictObject(dates), outputSchema: kpiOutput, annotations: readOnly, _meta: { ui: { resourceUri: kpiWidgetUri } },
  }, async ({ from, to }) => {
    if (from && to && from > to) return failure("The start date must be on or before the end date.");
    try {
      const data = await salesKpis(forTenant, orgId, from, to);
      return success(`PKR ${data.revenue} in revenue from ${data.orders} orders and ${data.units} units.`, data);
    } catch {
      return failure("Could not calculate sales metrics. Check the period and try again.");
    }
  });
}
