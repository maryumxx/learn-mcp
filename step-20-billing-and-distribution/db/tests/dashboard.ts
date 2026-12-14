import assert from "node:assert/strict";
import { salesKpis } from "../../src/dashboard-tools.ts";
import { saveOrder } from "../../src/order-tools.ts";
import { withLocalPostgres } from "./local-postgres.ts";

await withLocalPostgres(async forCompany => {
  const orgId = "local-a";
  const own = forCompany(orgId);
  await saveOrder(own, { orgId, userId: "tester", role: "member" }, {
    customerId: "C1", soldOn: "2026-11-15", reference: "dashboard-fixture", items: [{ productId: "P1", quantity: 2 }],
  });
  const kpis = await salesKpis(own, orgId, "2026-11-01", "2026-11-30");
  assert.deepEqual(kpis, { from: "2026-11-01", to: "2026-11-30", currency: "PKR", revenue: "251.00", averageOrder: "251.00", orders: 1, units: 2, customers: 1 });
  assert.equal((await salesKpis(own, orgId, "2026-12-01")).orders, 0);
  assert.equal((await salesKpis(forCompany("local-b"), orgId)).orders, 0);
  console.log("Dashboard totals, date filters, and tenant isolation passed.");
});
