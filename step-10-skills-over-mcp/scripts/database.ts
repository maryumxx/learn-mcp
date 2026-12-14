import { Client } from "@neondatabase/serverless";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { URL } from "node:url";

const migrationsPath = new URL("../db/migrations/", import.meta.url);
const seedTables = [
  ["staging.flat_sales", "order_id, source_line, sold_on, customer_id, customer_name, customer_email, customer_city, product_ids, product_names, category_ids, category_names, departments, catalog_prices, unit_prices, quantities"],
  ["sales.customers", "customer_id, name, email, city"],
  ["sales.categories", "category_id, name, department"],
  ["sales.products", "product_id, name, category_id, catalog_price"],
  ["sales.orders", "order_id, customer_id, sold_on"],
  ["sales.order_items", "order_id, line_no, product_id, quantity, unit_price"],
] as const;

async function migrate(client: Client) {
  const files = (await readdir(migrationsPath)).filter(name => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort();
  if (!files.length || new Set(files.map(name => name.slice(0, 4))).size !== files.length) {
    throw new Error("Check the SQL migration numbering.");
  }

  // A session lock serializes runs while each migration commits independently.
  await client.query("SELECT pg_advisory_lock(505000)");
  await client.query(`CREATE TABLE IF NOT EXISTS public.stockroom_schema_migrations (
    filename text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const history = await client.query<{ filename: string; checksum: string }>(
    "SELECT filename, checksum FROM public.stockroom_schema_migrations ORDER BY filename",
  );

  const migrations = await Promise.all(files.map(async name => {
    const sql = await readFile(new URL(name, migrationsPath), "utf8");
    const checksum = createHash("sha256").update(sql.replaceAll("\r\n", "\n")).digest("hex");
    return { name, sql, checksum };
  }));
  for (const [index, applied] of history.rows.entries()) {
    const current = migrations[index];
    if (!current || current.name !== applied.filename || current.checksum !== applied.checksum) {
      throw new Error(`Applied migration ${applied.filename} differs from the files on disk.`);
    }
  }

  for (const migration of migrations.slice(history.rowCount ?? 0)) {
    await client.query("BEGIN");
    try {
      await client.query(migration.sql);
      await client.query("INSERT INTO public.stockroom_schema_migrations (filename, checksum) VALUES ($1, $2)",
        [migration.name, migration.checksum]);
      await client.query("COMMIT");
      console.log(`Applied ${migration.name}.`);
    } catch (error) {
      await client.query("ROLLBACK");
      const code = error instanceof Error && "code" in error ? ` (${String(error.code)})` : "";
      throw new Error(`${migration.name} failed${code}.`);
    }
  }
  if (history.rows.length === migrations.length) console.log("All migrations are already applied.");
}

async function seed(client: Client, orgId: string) {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock(505001, hashtext($1))", [orgId]);
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const marker = await client.query("SELECT 1 FROM staging.seeded_companies WHERE org_id = $1", [orgId]);
    if (marker.rows.length) {
      await client.query("COMMIT");
      console.log("This company already has the demo seed.");
      return;
    }

    // The fixture must never overwrite or join with an existing company's sales.
    for (const [table] of seedTables) {
      const existing = await client.query(`SELECT 1 FROM ${table} WHERE org_id = $1 LIMIT 1`, [orgId]);
      if (existing.rows.length) throw new Error("This company already has sales data. Choose an empty test company.");
    }
    await client.query("SELECT set_config('app.tenant_id', $1, true)", ["stockroom-demo"]);
    const fixture: string[] = [];
    for (const [table] of seedTables) {
      // Keep the payload as text so prices retain Postgres numeric precision.
      const { rows } = await client.query<{ records: string }>(`SELECT jsonb_agg(src)::text AS records
        FROM ${table} src WHERE org_id = 'stockroom-demo'`);
      if (!rows[0]?.records) throw new Error("The demo seed is missing rows.");
      fixture.push(rows[0].records);
    }
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const [index, [table, fields]] of seedTables.entries()) {
      await client.query(`INSERT INTO ${table} (org_id, ${fields})
        SELECT $1, ${fields} FROM jsonb_populate_recordset(NULL::${table}, $2::jsonb)`, [orgId, fixture[index]]);
    }
    await client.query("INSERT INTO staging.seeded_companies (org_id) VALUES ($1)", [orgId]);
    await client.query("COMMIT");
    console.log("Copied the fictional sales into the requested company.");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

const command = process.argv[2];
const company = process.argv[3];
if (command !== "migrate" && command !== "migrate-all" && command !== "seed" && command !== "seed-enterprise") {
  throw new Error("Run npm run db:migrate-all or npm run db:seed -- <company-id>.");
}
const seeding = command === "seed" || command === "seed-enterprise";
if (seeding && (!company || !/^[a-zA-Z0-9_-]{1,128}$/.test(company) || company === "stockroom-demo")) {
  throw new Error("Supply a test company ID from the Step 10 D1 auth database.");
}

function databaseEndpoint(key: "NEON_MIGRATION_URL" | "NEON_ENTERPRISE_MIGRATION_URL") {
  const value = process.env[key];
  if (!value || !URL.canParse(value)) throw new Error(`Set a direct ${key} in db/.env.`);
  const endpoint = new URL(value);
  if (!/^postgres(?:ql)?:$/.test(endpoint.protocol) || /-pooler\./.test(endpoint.hostname)) {
    throw new Error("Use the direct Postgres connection URL for migrations and seeds.");
  }
  return endpoint;
}

const shared = databaseEndpoint("NEON_MIGRATION_URL");
const endpoints = [shared];
if (command === "migrate-all" || command === "seed-enterprise") {
  const dedicated = databaseEndpoint("NEON_ENTERPRISE_MIGRATION_URL");
  if (dedicated.host === shared.host && dedicated.pathname === shared.pathname) {
    throw new Error("Configure separate shared and enterprise databases.");
  }
  if (command === "seed-enterprise") endpoints.pop();
  endpoints.push(dedicated);
}

for (const endpoint of endpoints) {
  const client = new Client({ connectionString: endpoint.href, connectionTimeoutMillis: 8_000 });
  try {
    await client.connect();
    if (seeding) await seed(client, company);
    else await migrate(client);
  } catch (error) {
    // Driver errors may include connection information. Show only known messages or SQL states.
    const message = error instanceof Error ? error.message : "";
    const known = /^(Check the SQL migration|Applied migration |\d{4}_\w+\.sql failed|This company already has)/.test(message);
    const code = error instanceof Error && "code" in error && /^[0-9A-Z]{5}$/.test(String(error.code)) ? ` (${error.code})` : "";
    console.error(known ? message : `Database operation failed${code}. Check the direct URL and database permissions.`);
    process.exitCode = 1;
    break;
  } finally {
    await client.end().catch(() => undefined);
  }
}
