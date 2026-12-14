import { z } from "zod";

export const orderWidgetUri = "ui://stockroom/orders.html";
export const salesWidgetUri = "ui://stockroom/sales.html";
export const formWidgetUri = "ui://stockroom/order-form.html";

export const recordId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/);
export const orderSummary = z.object({
  orderId: recordId, soldOn: z.iso.date(), customerId: recordId, customer: z.string(),
  units: z.number().int().nonnegative(), revenue: z.string(),
});
export const listOutput = z.object({ orders: z.array(orderSummary), nextCursor: z.string().nullable(), currency: z.literal("PKR") });
export const groupBy = z.enum(["month", "product", "customer"]);
export const salesRow = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export const summaryOutput = z.object({ groupBy, currency: z.literal("PKR"), rows: z.array(salesRow) });
export const orderInput = z.strictObject({
  customerId: recordId, soldOn: z.iso.date(), reference: recordId.describe("Reuse the same order reference when you retry."),
  items: z.array(z.strictObject({ productId: recordId, quantity: z.number().int().min(1).max(10_000) })).min(1).max(30),
});
export const createOutput = z.object({
  order: z.object({
    orderId: recordId, customerId: recordId, soldOn: z.iso.date(), reference: recordId, revenue: z.string(),
    items: z.array(z.object({ productId: recordId, quantity: z.number().int(), unitPrice: z.string() })),
  }),
  currency: z.literal("PKR"), reused: z.boolean(),
});
