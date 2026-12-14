import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { createPurchase, getPurchase, inventoryKpis, listStock, supplierCatalog, transitionPurchase } from "../../src/inventory-data.ts";
import type { ForTenant, TenantTransaction } from "../../src/tenant-db.ts";

const db = new PGlite();
try {
  await db.transaction(async tx => tx.exec(await readFile("db/migrations/0001_inventory.sql", "utf8")));
  await db.exec(`INSERT INTO inventory.suppliers VALUES ('cedar','SUP-01','Cedar Packaging',3,'Fictional terms'), ('maple','SUP-01','Maple Wholesale',5,'Maple terms');
    INSERT INTO inventory.products VALUES ('cedar','BOX-10','Cedar cartons',8), ('maple','BOX-10','Maple cartons',10);
    INSERT INTO inventory.supplier_catalog VALUES ('cedar','SUP-01','BOX-10',125.50), ('maple','SUP-01','BOX-10',150.00);
    INSERT INTO inventory.stock_movements (org_id,movement_id,sku,delta) VALUES ('cedar','opening','BOX-10',4),('maple','opening','BOX-10',20)`);
  const company = (orgId: string): ForTenant => async operation => db.transaction(async tx => {
    await tx.exec("SET LOCAL ROLE stockroom_connector");
    await tx.query("SELECT set_config('app.tenant_id',$1,true)", [orgId]);
    return operation({ query: tx.query.bind(tx) } as unknown as TenantTransaction);
  });
  const a = company("cedar");
  const b = company("maple");
  const actor = { orgId: "cedar", userId: "manager", role: "admin" as const };
  assert.deepEqual((await listStock(a, "cedar", 10, undefined, true)).items.map(item => item.onHand), [4]);
  assert.deepEqual((await listStock(b, "maple", 10, undefined, true)).items, []);
  assert.equal((await listStock(b, "cedar", 10)).items.length, 0);
  await assert.rejects(supplierCatalog(b, "cedar", "SUP-01"), /not found/);
  assert.equal((await supplierCatalog(b, "maple", "SUP-01")).supplier.name, "Maple Wholesale");
  const input = { supplierId: "SUP-01", reference: "PO-TEST", items: [{ sku: "BOX-10", quantity: 5 }] };
  const order = await createPurchase(a, actor, input);
  assert.equal(order.total, "627.50");
  assert.equal((await createPurchase(a, actor, input)).orderId, order.orderId);
  await assert.rejects(createPurchase(a, actor, { ...input, items: [{ sku: "BOX-10", quantity: 7 }] }), /different details/);
  await assert.rejects(getPurchase(b, "maple", order.orderId), /not found/);
  await assert.rejects(transitionPurchase(b, "cedar", order.orderId, "received"), /not found/);
  await transitionPurchase(a, "cedar", order.orderId, "received");
  await transitionPurchase(a, "cedar", order.orderId, "received");
  assert.deepEqual(await inventoryKpis(a, "cedar"), { products: 1, lowStock: 0, unitsOnHand: 9, openOrders: 0 });
  assert.equal((await inventoryKpis(b, "maple")).unitsOnHand, 20);
  await assert.rejects(transitionPurchase(a, "cedar", order.orderId, "cancelled"), /already received/);
  console.log("Inventory verified forced RLS, supplier isolation, captured prices, idempotent purchase and receipt, and stock KPIs.");
} finally { await db.close(); }
