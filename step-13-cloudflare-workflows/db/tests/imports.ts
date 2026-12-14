import assert from "node:assert/strict";
import { processImportBatch, splitImportCsv, submitImport } from "../../src/order-imports.ts";
import type { TenantContext } from "../../src/tenant.ts";
import { withLocalPostgres } from "./local-postgres.ts";

await withLocalPostgres(async forCompany => {
  const tenant: TenantContext = { orgId: "local-a", userId: "author", role: "admin", sessionId: "test", tier: "shared", databaseBinding: "HYPERDRIVE" };
  const forTenant = forCompany(tenant.orgId);
  const valid = '"C1",2026-12-08,P1,2';
  const invalidQuantity = "C1,2026-12-08,P1,0";
  const missingProduct = "C1,2026-12-08,UNKNOWN,1";
  const csv = ["customer_id,sold_on,product_id,quantity", valid, invalidQuantity, missingProduct, ...Array<string>(48).fill(valid)].join("\r\n");
  const lines = splitImportCsv(csv);
  assert(lines);
  assert.equal(splitImportCsv(`unknown_header\n${valid}`), null);
  assert.equal(splitImportCsv(csv.padEnd(49_000, "0")), null);

  const job = await submitImport(forTenant, tenant, csv, lines);
  assert.deepEqual(await submitImport(forTenant, tenant, csv, lines), job);
  const first = { orgId: tenant.orgId, userId: tenant.userId, requestId: job.request_id, importId: job.import_id, firstRow: 2 };
  const admin = async () => "admin" as const;
  await processImportBatch(forTenant, tenant, { ...first, requestId: crypto.randomUUID() }, admin, false);
  const existingOrders = async (orgId: string) => (await forCompany(orgId)(db => db.query(`SELECT order_id FROM sales.orders WHERE org_id = 'local-a'`))).rows.length;
  assert.equal(await existingOrders("local-a"), 0);
  assert.equal((await forCompany("local-b")(db => db.query("SELECT import_id FROM sales.imports"))).rows.length, 0);
  await processImportBatch(forTenant, tenant, first, admin, false);
  await processImportBatch(forTenant, tenant, first, admin, false);
  assert.equal(await existingOrders("local-a"), 48);
  assert.equal(await existingOrders("local-b"), 0);

  // Simulate the current role lookup returning no membership after the first batch committed.
  await processImportBatch(forTenant, tenant, { ...first, firstRow: 52 }, async () => null, false);
  await processImportBatch(forTenant, tenant, { ...first, firstRow: 52 }, admin, false);
  assert.equal(await existingOrders("local-a"), 48);
  const { rows: [result] } = await forTenant(db => db.query(`SELECT i.refusal_reason,
    count(*) FILTER (WHERE r.status = 'done')::integer AS done,
    count(*) FILTER (WHERE r.status = 'failed')::integer AS failed,
    count(*) FILTER (WHERE r.status = 'pending')::integer AS pending
    FROM sales.imports i JOIN sales.import_rows r USING (org_id, import_id)
    WHERE i.import_id = $1 GROUP BY i.refusal_reason`, [job.import_id]));
  assert.deepEqual(result, { refusal_reason: "Import stopped because the starter is no longer a company member.", done: 48, failed: 2, pending: 1 });

  const secondCsv = `customer_id,sold_on,product_id,quantity\n${valid}`;
  const second = await submitImport(forTenant, tenant, secondCsv, [valid]);
  await processImportBatch(forTenant, tenant, { ...first, requestId: second.request_id, importId: second.import_id }, admin, true);
  assert.equal(await existingOrders("local-a"), 48);
  assert.deepEqual((await forTenant(db => db.query("SELECT status FROM sales.import_rows WHERE import_id = $1", [second.import_id]))).rows, [{ status: "failed" }]);
  console.log("Order imports passed duplicate delivery, row failures, role removal, dead-letter and tenant isolation checks.");
});
