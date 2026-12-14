import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { routeTenantDatabase, tenantContext } from "../../src/tenant.ts";
import { URL } from "node:url";

const bindings = {
  LOCAL_DATABASE_URL: process.env.LOCAL_DATABASE_URL,
  LOCAL_ENTERPRISE_DATABASE_URL: process.env.LOCAL_ENTERPRISE_DATABASE_URL,
};
assert(bindings.LOCAL_DATABASE_URL && bindings.LOCAL_ENTERPRISE_DATABASE_URL, "Set the isolated development database URLs.");
const sharedEndpoint = new URL(bindings.LOCAL_DATABASE_URL);
const dedicatedEndpoint = new URL(bindings.LOCAL_ENTERPRISE_DATABASE_URL);
assert.notEqual(sharedEndpoint.host, dedicatedEndpoint.host, "The tier fixtures need distinct development endpoints.");

const fixture = { userId: "tenancy-fixture", sessionId: "fixture-session", role: "member" };
const shared = tenantContext.parse({ ...fixture, orgId: "step07-shared", tier: "shared", databaseBinding: "HYPERDRIVE" });
const dedicated = tenantContext.parse({ ...fixture, orgId: "step07-enterprise", tier: "enterprise", databaseBinding: "ENTERPRISE_HYPERDRIVE" });
execFileSync(process.execPath, ["scripts/database.ts", "seed", shared.orgId], { stdio: "ignore", timeout: 25_000 });
execFileSync(process.execPath, ["scripts/database.ts", "seed-enterprise", dedicated.orgId], { stdio: "ignore", timeout: 25_000 });

for (const [own, other] of [[shared, dedicated], [dedicated, shared]]) {
  const forTenant = routeTenantDatabase(bindings, own, true);
  await forTenant(async db => {
    // This query relies on the transaction's RLS policy for tenant filtering.
    const visible = await db.query<{ org_id: string; orders: number }>("SELECT org_id, count(*)::int AS orders FROM sales.orders GROUP BY org_id");
    assert.deepEqual(visible.rows, [{ org_id: own.orgId, orders: 48 }]);
    const searched = await db.query("SELECT order_id FROM sales.orders WHERE org_id = $1 AND order_id = $2", [other.orgId, "ORD-0048"]);
    assert.equal(searched.rowCount, 0);
  });
  await assert.rejects(forTenant(db => db.query(`INSERT INTO sales.company_settings
    (org_id, currency, fiscal_year_start_month, sales_threshold) VALUES ($1, 'PKR', 1, 0)`, [other.orgId]), "write"), { code: "42501" });
}
console.log("Both tiers returned exactly their own 48 orders and rejected a write under the other company's ID.");
