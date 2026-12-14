import assert from "node:assert/strict";
import type { MemberIdentity } from "../../src/company.ts";
import { compileReport, createReportRecord, finishReport, setReportState } from "../../src/report-data.ts";
import { readReport } from "../../src/report-tools.ts";
import { withLocalPostgres } from "./local-postgres.ts";

await withLocalPostgres(async forCompany => {
  const starter: MemberIdentity = { orgId: "local-a", userId: "starter", role: "member" };
  const admin: MemberIdentity = { ...starter, userId: "admin", role: "admin" };
  const forTenant = forCompany(starter.orgId);
  await forTenant(async db => {
    await db.query(`INSERT INTO sales.orders (org_id, order_id, customer_id, sold_on)
      SELECT 'local-a', 'fixture-' || n, 'C1', CASE WHEN n = 202 THEN DATE '2025-12-31' ELSE DATE '2026-12-08' END FROM generate_series(1, 202) AS n`);
    await db.query(`INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
      SELECT 'local-a', 'fixture-' || n, 1, 'P1', 2, 125.50 FROM generate_series(1, 202) AS n`);
  }, "write");
  const report = await compileReport(forTenant, starter.orgId, 2026);
  assert.deepEqual([report.orders, report.units, report.revenue], [201, 402, "50451.00"]);
  assert.deepEqual(report.months, [{ key: "2026-12", units: 402, revenue: "50451.00" }]);
  assert.deepEqual(report.customers, [{ key: "C1", units: 402, revenue: "50451.00" }]);
  assert.deepEqual(report.products, [{ key: "P1", units: 402, revenue: "50451.00" }]);
  assert.equal((await compileReport(forCompany("local-b"), starter.orgId, 2026)).orders, 0);

  const firstId = await createReportRecord(forTenant, starter, 2026, "first");
  assert.equal(await createReportRecord(forTenant, starter, 2026, "first"), firstId);
  const first = { ...starter, requestId: firstId, year: 2026 };
  await setReportState(forTenant, first, "waiting", null, report);
  assert.equal((await readReport(forTenant, starter, firstId))?.summary, null);
  assert.equal(await readReport(forTenant, admin, firstId), undefined);
  assert.equal(await readReport(forCompany("local-b"), starter, firstId), undefined);

  const approval = { orgId: admin.orgId, userId: admin.userId, requestId: crypto.randomUUID(), runId: firstId };
  await assert.rejects(finishReport(forTenant, first, { ...approval, orgId: "local-b" }, async () => admin), /does not match/);
  await finishReport(forTenant, first, approval, async userId => userId === admin.userId ? { ...admin, role: "member" } : starter);
  assert.match((await readReport(forTenant, starter, firstId))?.reason ?? "", /no longer a company admin/);
  await finishReport(forTenant, first, approval, async userId => userId === admin.userId ? admin : starter);
  assert.equal((await readReport(forTenant, starter, firstId))?.summary, null);

  const secondId = await createReportRecord(forTenant, starter, 2026, "second");
  const second = { ...first, requestId: secondId };
  await setReportState(forTenant, second, "waiting", null, report);
  await finishReport(forTenant, second, { ...approval, runId: secondId }, async userId => userId === admin.userId ? admin : starter);
  assert.equal((await readReport(forTenant, starter, secondId))?.state, "published");
  assert.deepEqual((await readReport(forTenant, starter, secondId))?.summary, report);
  console.log("Sales reports passed pagination, tenant isolation, current approver role, and publication checks.");
});
