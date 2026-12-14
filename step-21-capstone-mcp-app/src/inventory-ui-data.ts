import { z } from "zod";

export const stockUri = "ui://inventory/stock.html";
export const reorderUri = "ui://inventory/reorder.html";
export const purchaseUri = "ui://inventory/purchase.html";
export const kpiUri = "ui://inventory/kpis.html";

export const code = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}$/);
export const orderId = z.uuid();
export const page = z.number().int().min(1).max(25).default(10);
const amount = z.string().regex(/^\d{1,20}\.\d{2}$/);
const productLine = z.strictObject({ sku: code, quantity: z.number().int().min(1).max(10000) });
const items = z.array(productLine).max(20);
export const purchaseInput = z.strictObject({ supplierId: code, reference: code, items: items.min(1) });
export const draftPatch = z.strictObject({ supplierId: code.optional(), items: items.min(1).optional() })
  .refine(value => value.supplierId !== undefined || value.items !== undefined, "Set a supplier or add items.");
export const draftOutput = z.object({ draft: z.object({ supplierId: code.optional(), reference: code, items }).nullable() });
export const stockOutput = z.object({ items: z.array(z.object({ sku: code, name: z.string(), onHand: z.number().int(), reorderPoint: z.number().int().nonnegative() })).max(25),
  nextSku: code.nullable() });
export const suppliersOutput = z.object({ suppliers: z.array(z.object({ supplierId: code, name: z.string(), leadDays: z.number().int().nonnegative() })).max(25) });
export const supplierCatalogOutput = z.object({ supplier: z.object({ supplierId: code, name: z.string(), leadDays: z.number().int(), orderingTerms: z.string() }),
  items: z.array(z.object({ sku: code, name: z.string(), unitCost: amount })).max(25), currency: z.literal("PKR") });
export const purchaseOutput = z.object({ orderId, supplierId: code, reference: code, status: z.enum(["open", "received", "cancelled"]),
  items: z.array(productLine.extend({ unitCost: amount })).max(20), total: amount, currency: z.literal("PKR") });
export const purchasesOutput = z.object({ orders: z.array(purchaseOutput.pick({ orderId: true, supplierId: true, reference: true, status: true })).max(25) });
export const kpiOutput = z.object({ products: z.number().int().nonnegative(), lowStock: z.number().int().nonnegative(),
  unitsOnHand: z.number().int(), openOrders: z.number().int().nonnegative() });
