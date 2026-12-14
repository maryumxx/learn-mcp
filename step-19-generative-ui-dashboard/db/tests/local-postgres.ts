import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import type { ForTenant, TenantTransaction } from "../../src/tenant-db.ts";

export async function withLocalPostgres(test: (forCompany: (orgId: string) => ForTenant) => Promise<void>) {
  const db = new PGlite({ extensions: { vector } });
  try {
    await db.exec("CREATE DATABASE stockroom");
    await db.exec("CREATE TABLE public.stockroom_schema_migrations (filename text PRIMARY KEY)");
    for (const filename of (await readdir("db/migrations")).filter(name => name.endsWith(".sql")).sort()) {
      const sql = await readFile(`db/migrations/${filename}`, "utf8");
      await db.transaction(transaction => transaction.exec(sql));
    }
    // Fixtures run before switching to the restricted connection role used by the app.
    await db.exec(`INSERT INTO sales.customers VALUES ('local-a','C1','Fixture Store','a@example.test','Lahore');
      INSERT INTO sales.categories VALUES ('local-a','CAT1','Fixture','Fixture');
      INSERT INTO sales.products VALUES ('local-a','P1','Fixture Item','CAT1',125.50);`);
    await test(orgId => async operation => db.transaction(async transaction => {
      await transaction.exec("SET LOCAL ROLE stockroom_connector");
      await transaction.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      // Translate PGlite's affected row count to the pg Client result used by the Worker.
      const query = async (sql: string, values?: unknown[]) => {
        const result = await transaction.query(sql, values);
        return { ...result, rowCount: result.affectedRows ?? result.rows.length };
      };
      return operation({ query } as TenantTransaction);
    }));
  } finally {
    await db.close();
  }
}
