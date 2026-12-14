import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { MemberIdentity } from "./company";
import { questionSql } from "./sales-queries";
import { dates, failure, readOnly, salesRow, success } from "./sales-tools";
import type { ForTenant, TenantTransaction } from "./tenant-db";

export const createOrderToolName = "create_order";

const recordId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/);
const pageSize = z.number().int().min(1).max(25).optional();
const orderSummary = z.object({
  orderId: recordId,
  soldOn: z.iso.date(),
  customerId: recordId,
  customer: z.string(),
  units: z.number().int().nonnegative(),
  revenue: z.string(),
});
const pageCursor = z.tuple([z.iso.date(), recordId]);
const listInput = z.strictObject({
  ...dates,
  orderId: recordId.optional().describe("Filter by an order ID in the connected company."),
  customerId: recordId.optional(),
  productId: recordId.optional(),
  limit: pageSize,
  cursor: z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/).optional(),
});
const listOutput = z.object({ orders: z.array(orderSummary), nextCursor: z.string().nullable(), currency: z.literal("PKR") });
const groups = { month: "monthly_revenue", product: "top_products", customer: "top_customers" } as const;
const groupBy = z.enum(["month", "product", "customer"]);
const summaryInput = z.strictObject({ ...dates, groupBy, limit: pageSize });
const summaryOutput = z.object({ groupBy, currency: z.literal("PKR"), rows: z.array(salesRow) });
const orderInput = z.strictObject({
  customerId: recordId,
  soldOn: z.iso.date(),
  reference: recordId.describe("A unique order reference from the customer. Reuse it if you retry the same order."),
  items: z.array(z.strictObject({ productId: recordId, quantity: z.number().int().min(1).max(10_000) })).min(1).max(30),
});
const createdOrder = z.object({
  orderId: recordId,
  customerId: recordId,
  soldOn: z.iso.date(),
  reference: recordId,
  revenue: z.string(),
  items: z.array(z.object({ productId: recordId, quantity: z.number().int(), unitPrice: z.string() })),
});
const createOutput = z.object({ order: createdOrder, currency: z.literal("PKR"), reused: z.boolean() });

const listOrdersSql = `
  WITH page AS (
    SELECT o.org_id, o.order_id, o.sold_on, o.customer_id, c.name AS customer
    FROM sales.orders o JOIN sales.customers c USING (org_id, customer_id)
    WHERE o.org_id = $1 AND ($2::date IS NULL OR o.sold_on >= $2) AND ($3::date IS NULL OR o.sold_on <= $3)
      AND ($4::text IS NULL OR o.customer_id = $4)
      AND ($5::text IS NULL OR EXISTS (
        SELECT 1 FROM sales.order_items i WHERE i.org_id = o.org_id AND i.order_id = o.order_id AND i.product_id = $5
      ))
      AND ($6::date IS NULL OR (o.sold_on, o.order_id) < ($6, $7::text))
      AND ($9::text IS NULL OR o.order_id = $9)
    ORDER BY o.sold_on DESC, o.order_id DESC LIMIT $8
  )
  SELECT p.order_id AS "orderId", to_char(p.sold_on, 'YYYY-MM-DD') AS "soldOn",
         p.customer_id AS "customerId", p.customer,
         coalesce(sum(i.quantity), 0)::integer AS units,
         round(coalesce(sum(i.quantity * i.unit_price), 0), 2)::text AS revenue
  FROM page p LEFT JOIN sales.order_items i USING (org_id, order_id)
  GROUP BY p.order_id, p.sold_on, p.customer_id, p.customer
  ORDER BY p.sold_on DESC, p.order_id DESC`;

class OrderError extends Error {}
const missingReference = "Customer or product not found for this company. Check the IDs and try again.";

function encodeCursor(order: z.infer<typeof orderSummary>) {
  return btoa(JSON.stringify([order.soldOn, order.orderId])).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeCursor(cursor: string | undefined): [string | null, string | null] {
  if (!cursor) return [null, null];
  try {
    const text = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
    return pageCursor.parse(JSON.parse(text));
  } catch {
    throw new OrderError("Use the nextCursor from the previous page, or start without a cursor.");
  }
}

async function readOrder(db: TenantTransaction, orgId: string, orderId: string) {
  const result = await db.query(`SELECT o.order_id AS "orderId", o.customer_id AS "customerId",
      to_char(o.sold_on, 'YYYY-MM-DD') AS "soldOn", o.external_reference AS reference,
      round(sum(i.quantity * i.unit_price), 2)::text AS revenue,
      jsonb_agg(jsonb_build_object('productId', i.product_id, 'quantity', i.quantity,
                                  'unitPrice', i.unit_price::text) ORDER BY i.line_no) AS items
    FROM sales.orders o JOIN sales.order_items i USING (org_id, order_id)
    WHERE o.org_id = $1 AND o.order_id = $2
    GROUP BY o.order_id, o.customer_id, o.sold_on, o.external_reference`, [orgId, orderId]);
  return createdOrder.parse(result.rows[0]);
}

async function writeOrder(db: TenantTransaction, identity: MemberIdentity, order: z.infer<typeof orderInput>, fingerprint: string) {
  const { orgId, userId } = identity;
  const { customerId, soldOn, reference, items } = order;
  const orderId = crypto.randomUUID();
  const inserted = await db.query(`INSERT INTO sales.orders (org_id, order_id, customer_id, sold_on, external_reference, request_hash, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (org_id, external_reference) DO NOTHING RETURNING order_id`,
    [orgId, orderId, customerId, soldOn, reference, fingerprint, userId]);

  if (!inserted.rowCount) {
    const previous = await db.query<{ order_id: string; request_hash: string }>(`SELECT order_id, request_hash
      FROM sales.orders WHERE org_id = $1 AND external_reference = $2`, [orgId, reference]);
    if (previous.rows[0]?.request_hash !== fingerprint) {
      throw new OrderError("This order reference already has different details. Check the original order or use a new reference.");
    }
    return { order: await readOrder(db, orgId, previous.rows[0].order_id), reused: true };
  }

  // The database copies prices as numeric values inside the transaction.
  const insertedItems = await db.query(`INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
    SELECT $1, $2, item.line_no::integer, p.product_id, item.quantity, p.catalog_price
    FROM unnest($3::text[], $4::integer[]) WITH ORDINALITY AS item(product_id, quantity, line_no)
    JOIN sales.products p ON p.org_id = $1 AND p.product_id = item.product_id`,
    [orgId, orderId, items.map(item => item.productId), items.map(item => item.quantity)]);
  if (insertedItems.rowCount !== items.length) throw new OrderError(missingReference);
  return { order: await readOrder(db, orgId, orderId), reused: false };
}

export function registerOrderTools(server: McpServer, forTenant: ForTenant, identity: MemberIdentity, canWrite: boolean) {
  server.registerTool("list_orders", {
    title: "List your company's orders",
    description: "Page through orders from newest to oldest. Filter by order ID, date range, customer ID or product ID. Use nextCursor to continue.",
    inputSchema: listInput, outputSchema: listOutput, annotations: readOnly,
  }, async ({ from, to, orderId, customerId, productId, limit = 10, cursor }) => {
    if (from && to && from > to) return failure("The start date must be on or before the end date.");
    try {
      const [cursorDate, cursorId] = decodeCursor(cursor);
      const { rows } = await forTenant(db => db.query(listOrdersSql, [
        identity.orgId, from ?? null, to ?? null, customerId ?? null, productId ?? null, cursorDate, cursorId, limit + 1, orderId ?? null,
      ]));
      const orders = z.array(orderSummary).parse(rows.slice(0, limit));
      const nextCursor = rows.length > limit ? encodeCursor(orders[orders.length - 1]) : null;
      return success(`Returned ${orders.length} orders.`, listOutput.parse({ orders, nextCursor, currency: "PKR" }));
    } catch (error) {
      return failure(error instanceof OrderError ? error.message : "Could not list orders. Try again.");
    }
  });

  server.registerTool("get_sales_summary", {
    title: "Summarize your company's sales",
    description: "Summarize sales revenue by month, product or customer, optionally within a date range. Amounts are in PKR.",
    inputSchema: summaryInput, outputSchema: summaryOutput, annotations: readOnly,
  }, async ({ groupBy, from, to, limit = 12 }) => {
    if (from && to && from > to) return failure("The start date must be on or before the end date.");
    try {
      const { rows } = await forTenant(db => db.query(questionSql[groups[groupBy]], [identity.orgId, from ?? null, to ?? null, limit]));
      return success(`Summarized sales by ${groupBy}.`, summaryOutput.parse({ groupBy, currency: "PKR", rows }));
    } catch {
      return failure("Could not summarize sales. Try again.");
    }
  });

  server.registerTool(createOrderToolName, {
    title: "Create a sales order",
    description: "Record a new order for your company using an existing customer, product IDs, quantities, and a unique reference. Prices come from the catalog. Reuse the reference when retrying the same order.",
    inputSchema: orderInput,
    outputSchema: createOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (order) => {
    if (!canWrite) return failure("403 Forbidden. Reconnect with the sales:write scope to create orders.");
    if (new Set(order.items.map(item => item.productId)).size !== order.items.length) {
      return failure("Include each product once and combine repeated quantities.");
    }
    const items = [...order.items].sort((a, b) => a.productId < b.productId ? -1 : 1);
    try {
      const canonical = JSON.stringify([order.customerId, order.soldOn, items.map(item => [item.productId, item.quantity])]);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)));
      const fingerprint = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
      const result = await forTenant(db => writeOrder(db, identity, { ...order, items }, fingerprint), "write");
      const data = createOutput.parse({ ...result, currency: "PKR" });
      return success(data.reused ? "This order was already saved." : "Saved the order and its items.", data);
    } catch (error) {
      if (error instanceof OrderError) return failure(error.message);
      if (error instanceof Error && "code" in error && error.code === "23503") return failure(missingReference);
      return failure("Could not confirm the order. Retry the same details with the same reference to avoid a duplicate.");
    }
  });
}
