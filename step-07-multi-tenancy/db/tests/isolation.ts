import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { URL } from "node:url";
import { Client } from "pg";
import { tenantDatabase } from "../../src/tenant-db.ts";

const ownerUrl = process.env.NEON_MIGRATION_URL;
const connectorUrl = process.env.LOCAL_DATABASE_URL;
assert(ownerUrl && connectorUrl, "Configure the dev branch URLs in db/.env and .dev.vars first.");
const ownerEndpoint = new URL(ownerUrl);
const connectorEndpoint = new URL(connectorUrl);
assert.equal(ownerEndpoint.hostname, connectorEndpoint.hostname, "The two logins must reference the same dev branch.");
assert.equal(ownerEndpoint.pathname, connectorEndpoint.pathname, "Both logins must use the same database.");
assert.notEqual(ownerEndpoint.username, connectorEndpoint.username, "Use a separate login for the Worker.");

const connectorTables = ["sales.customers", "sales.categories", "sales.products", "sales.orders", "sales.order_items", "staging.flat_sales"];
const privateTables = ["staging.sales_lines_1nf", "staging.orders_2nf", "staging.products_2nf", "staging.order_items_2nf", "staging.seeded_companies"];
const allTables = [...connectorTables, ...privateTables];
const fixtureA = "step06-matrix-a";
const fixtureB = "step06-matrix-b";
ownerEndpoint.searchParams.set("sslmode", "verify-full");
connectorEndpoint.searchParams.set("sslmode", "verify-full");
const owner = new Client({ connectionString: ownerEndpoint.href, connectionTimeoutMillis: 8_000 });
const actor = new Client({ connectionString: connectorEndpoint.href, connectionTimeoutMillis: 8_000 });

function assertWritePolicy(relation: string, usingExpression: string | null, checkExpression: string | null) {
  assert(checkExpression && checkExpression === usingExpression, `${relation} is missing the matching WITH CHECK.`);
}

try {
  await owner.connect();
  await actor.connect();
  const { rows: [role] } = await actor.query<{ restricted: boolean }>(`
    SELECT NOT rolbypassrls AND NOT rolsuper AND NOT rolcreaterole AS restricted
    FROM pg_roles WHERE rolname = current_user`);
  assert.equal(role.restricted, true);

  const catalog = await owner.query<{
    relation: string; enabled: boolean; forced: boolean; using_expr: string | null; checks: string | null;
    connector_truncate: boolean; owner_truncate: boolean;
  }>(`SELECT n.nspname || '.' || c.relname AS relation, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
       pg_get_expr(p.polqual, c.oid) AS using_expr, pg_get_expr(p.polwithcheck, c.oid) AS checks,
       has_table_privilege($2::name, c.oid, 'TRUNCATE') AS connector_truncate,
       has_table_privilege(current_user, c.oid, 'TRUNCATE') AS owner_truncate
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_policy p ON p.polrelid = c.oid AND p.polname = 'company_isolation'
    WHERE (n.nspname || '.' || c.relname) = ANY($1::text[])`, [allTables, connectorEndpoint.username]);
  assert.equal(catalog.rowCount, allTables.length);
  for (const spec of catalog.rows) {
    assert(spec.enabled && spec.forced, `${spec.relation} needs forced row security.`);
    assertWritePolicy(spec.relation, spec.using_expr, spec.checks);
    assert(!spec.connector_truncate && !spec.owner_truncate, `${spec.relation} grants TRUNCATE.`);
  }

  // A policy can inherit USING for writes. The checklist still requires a separate WITH CHECK.
  await owner.query("BEGIN");
  try {
    await owner.query("CREATE TEMP TABLE missing_write_check (org_id text)");
    await owner.query(`CREATE POLICY company_isolation ON missing_write_check
      USING (org_id = current_setting('app.tenant_id', true))`);
    const { rows: [policy] } = await owner.query<{ using_expr: string; checks: string | null }>(`
      SELECT pg_get_expr(polqual, polrelid) AS using_expr, pg_get_expr(polwithcheck, polrelid) AS checks
      FROM pg_policy WHERE polrelid = 'pg_temp.missing_write_check'::regclass`);
    assert.throws(() => assertWritePolicy("missing_write_check", policy.using_expr, policy.checks), /missing the matching WITH CHECK/);
  } finally {
    await owner.query("ROLLBACK");
  }

  const surfaces = await actor.query(`SELECT 'view' AS kind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('sales', 'staging', 'public') AND c.relkind IN ('v', 'm')
      AND has_table_privilege(c.oid, 'SELECT')
      AND (c.relkind = 'm' OR NOT coalesce(c.reloptions @> ARRAY['security_invoker=true'], false))
    UNION ALL SELECT 'function' FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('sales', 'staging', 'public') AND p.prosecdef AND has_function_privilege(p.oid, 'EXECUTE')`);
  assert.equal(surfaces.rowCount, 0, "The connector can reach a privileged view or function.");

  for (const orgId of [fixtureA, fixtureB]) {
    execFileSync(process.execPath, ["scripts/database.ts", "seed", orgId], { stdio: "ignore", timeout: 25_000 });
  }
  for (const table of connectorTables) {
    assert.equal((await actor.query(`SELECT 1 FROM ${table} LIMIT 1`)).rowCount, 0, `${table} exposes rows without a company.`);
  }
  for (const orgId of [fixtureA, fixtureB]) {
    const forTenant = tenantDatabase(connectorEndpoint.href, { orgId, userId: "matrix-member", role: "member" });
    await forTenant(async db => {
      for (const table of connectorTables) {
        // Deliberately omit WHERE so this assertion depends on RLS itself.
        const { rows } = await db.query<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${table}`);
        assert.deepEqual(rows, [{ org_id: orgId }], `${table} exposed another company or returned no fixture.`);
      }
    });
  }
  for (const table of privateTables) {
    await assert.rejects(actor.query(`SELECT 1 FROM ${table} LIMIT 1`), { code: "42501" });
  }

  await actor.query("BEGIN");
  try {
    await actor.query("SELECT set_config('app.tenant_id', $1, true)", [fixtureA]);
    const visible = await actor.query<{ count: number }>("SELECT count(*)::int AS count FROM sales.orders");
    assert.equal(visible.rows[0].count, 48);
    await assert.rejects(actor.query(`INSERT INTO sales.orders (org_id, order_id, sold_on, customer_id)
      VALUES ($1, $2, DATE '2026-12-07', 'C001')`, [fixtureB, randomUUID()]), { code: "42501" });
  } finally {
    await actor.query("ROLLBACK");
  }
  assert.equal((await actor.query("SELECT 1 FROM sales.orders LIMIT 1")).rowCount, 0, "Tenant context survived a transaction.");
  assert.equal((await owner.query("SELECT 1 FROM sales.orders LIMIT 1")).rowCount, 0, "The owner bypassed forced RLS.");
  console.log("Isolation matrix passed for all 11 business tables and both company fixtures.");
} catch (error) {
  if (error instanceof assert.AssertionError) console.error(error.message);
  else console.error("Could not finish the isolation matrix. Check the dev credentials, migration and seed.");
  process.exitCode = 1;
} finally {
  await actor.end().catch(() => undefined);
  await owner.end().catch(() => undefined);
}
