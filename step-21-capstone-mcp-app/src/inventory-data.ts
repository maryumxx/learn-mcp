import type { z } from "zod";
import type { MemberIdentity } from "./company";
import { kpiOutput, purchaseOutput, purchasesOutput, stockOutput, supplierCatalogOutput, suppliersOutput, type purchaseInput } from "./inventory-ui-data";
import type { ForTenant, TenantTransaction } from "./tenant-db";

export class InventoryError extends Error {}
type PurchaseInput = z.infer<typeof purchaseInput>;

const balances = `SELECT p.sku, p.name, p.reorder_point AS "reorderPoint", COALESCE(sum(m.delta), 0)::integer AS "onHand"
  FROM inventory.products p LEFT JOIN inventory.stock_movements m USING (org_id, sku)
  WHERE p.org_id = $1 GROUP BY p.sku, p.name, p.reorder_point`;

export async function listStock(forTenant: ForTenant, orgId: string, limit: number, afterSku?: string, onlyLow = false) {
  const { rows } = await forTenant(db => db.query<{ sku: string }>(`WITH levels AS (${balances}) SELECT * FROM levels
    WHERE (NOT $2::boolean OR "onHand" <= "reorderPoint") AND ($3::text IS NULL OR sku > $3) ORDER BY sku LIMIT $4`,
  [orgId, onlyLow, afterSku ?? null, limit + 1]));
  return stockOutput.parse({ items: rows.slice(0, limit), nextSku: rows.length > limit ? rows[limit - 1].sku : null });
}

export async function inventoryKpis(forTenant: ForTenant, orgId: string) {
  const { rows: [row] } = await forTenant(db => db.query(`WITH levels AS (${balances}) SELECT count(*)::integer AS products,
    count(*) FILTER (WHERE "onHand" <= "reorderPoint")::integer AS "lowStock", COALESCE(sum("onHand"), 0)::text AS "unitsOnHand",
    (SELECT count(*)::integer FROM inventory.purchase_orders WHERE org_id = $1 AND status = 'open') AS "openOrders" FROM levels`, [orgId]));
  return kpiOutput.parse({ ...row, unitsOnHand: Number(row.unitsOnHand) });
}

export async function listSuppliers(forTenant: ForTenant, orgId: string, limit: number, sku?: string) {
  const { rows } = await forTenant(db => db.query(`SELECT s.supplier_id AS "supplierId", s.name, s.lead_days AS "leadDays"
    FROM inventory.suppliers s WHERE s.org_id = $1 AND ($2::text IS NULL OR EXISTS(
      SELECT 1 FROM inventory.supplier_catalog c WHERE c.org_id = s.org_id AND c.supplier_id = s.supplier_id AND c.sku = $2))
    ORDER BY s.lead_days, s.supplier_id LIMIT $3`, [orgId, sku ?? null, limit]));
  return suppliersOutput.parse({ suppliers: rows });
}

export async function supplierCatalog(forTenant: ForTenant, orgId: string, supplierId: string) {
  return forTenant(async db => {
    const { rows: [supplier] } = await db.query(`SELECT supplier_id AS "supplierId", name, lead_days AS "leadDays", ordering_terms AS "orderingTerms"
      FROM inventory.suppliers WHERE org_id = $1 AND supplier_id = $2`, [orgId, supplierId]);
    if (!supplier) throw new InventoryError("Supplier not found in this company.");
    const { rows: items } = await db.query(`SELECT p.sku, p.name, c.unit_cost::text AS "unitCost"
      FROM inventory.supplier_catalog c JOIN inventory.products p USING (org_id, sku)
      WHERE c.org_id = $1 AND c.supplier_id = $2 ORDER BY p.sku LIMIT 25`, [orgId, supplierId]);
    return supplierCatalogOutput.parse({ supplier, items, currency: "PKR" });
  });
}

async function readPurchase(db: TenantTransaction, orgId: string, id: string) {
  const { rows: [row] } = await db.query(`SELECT o.order_id AS "orderId", o.supplier_id AS "supplierId", o.reference, o.status,
    jsonb_agg(jsonb_build_object('sku', i.sku, 'quantity', i.quantity, 'unitCost', i.unit_cost::text) ORDER BY i.sku) AS items,
    round(sum(i.quantity * i.unit_cost), 2)::text AS total
    FROM inventory.purchase_orders o JOIN inventory.purchase_items i USING (org_id, order_id)
    WHERE o.org_id = $1 AND o.order_id = $2 GROUP BY o.order_id, o.supplier_id, o.reference, o.status`, [orgId, id]);
  if (!row) throw new InventoryError("Purchase order not found in this company.");
  return purchaseOutput.parse({ ...row, currency: "PKR" });
}

export function getPurchase(forTenant: ForTenant, orgId: string, id: string) {
  return forTenant(db => readPurchase(db, orgId, id));
}

export async function listPurchases(forTenant: ForTenant, orgId: string, limit: number, status?: string) {
  const { rows } = await forTenant(db => db.query(`SELECT order_id AS "orderId", supplier_id AS "supplierId", reference, status
    FROM inventory.purchase_orders WHERE org_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY placed_at DESC, order_id LIMIT $3`,
  [orgId, status ?? null, limit]));
  return purchasesOutput.parse({ orders: rows });
}

export async function createPurchase(forTenant: ForTenant, actor: MemberIdentity, request: PurchaseInput) {
  const { orgId, userId } = actor;
  const { supplierId, reference } = request;
  const lines = [...request.items].sort((a, b) => a.sku.localeCompare(b.sku));
  if (new Set(lines.map(line => line.sku)).size !== lines.length) throw new InventoryError("Use each SKU once and combine quantities.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([supplierId, lines])));
  const fingerprint = Buffer.from(digest).toString("hex");
  return forTenant(async db => {
    const orderId = crypto.randomUUID();
    const inserted = await db.query(`INSERT INTO inventory.purchase_orders (org_id, order_id, supplier_id, reference, created_by, fingerprint)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (org_id, reference) DO NOTHING RETURNING order_id`, [orgId, orderId, supplierId, reference, userId, fingerprint]);
    if (!inserted.rows.length) {
      const { rows: [prior] } = await db.query<{ order_id: string; fingerprint: string }>(`SELECT order_id, fingerprint FROM inventory.purchase_orders
        WHERE org_id = $1 AND reference = $2`, [orgId, reference]);
      if (prior?.fingerprint !== fingerprint) throw new InventoryError("This reference already has different details. Use a new reference.");
      return readPurchase(db, orgId, prior.order_id);
    }
    const { rows } = await db.query(`INSERT INTO inventory.purchase_items (org_id, order_id, sku, quantity, unit_cost)
      SELECT $1, $2, item.sku, item.quantity, catalog.unit_cost
      FROM jsonb_to_recordset($4::jsonb) AS item(sku text, quantity integer)
      JOIN inventory.supplier_catalog catalog ON catalog.org_id = $1 AND catalog.supplier_id = $3 AND catalog.sku = item.sku RETURNING sku`,
    [orgId, orderId, supplierId, JSON.stringify(lines)]);
    if (rows.length !== lines.length) throw new InventoryError("One or more items are unavailable from this supplier.");
    return readPurchase(db, orgId, orderId);
  }, "write");
}

export function transitionPurchase(forTenant: ForTenant, orgId: string, id: string, after: "received" | "cancelled") {
  return forTenant(async db => {
    const { rows } = await db.query(`UPDATE inventory.purchase_orders SET status = $3 WHERE org_id = $1 AND order_id = $2 AND status = 'open'
      RETURNING order_id`, [orgId, id, after]);
    if (!rows.length) {
      const current = await readPurchase(db, orgId, id);
      if (current.status === after) return current;
      throw new InventoryError(`This purchase order is already ${current.status}.`);
    }
    if (after === "received") {
      await db.query(`INSERT INTO inventory.stock_movements (org_id, movement_id, sku, delta, order_id)
        SELECT org_id, order_id::text || '-' || sku, sku, quantity, order_id FROM inventory.purchase_items
        WHERE org_id = $1 AND order_id = $2`, [orgId, id]);
    }
    return readPurchase(db, orgId, id);
  }, "write");
}
