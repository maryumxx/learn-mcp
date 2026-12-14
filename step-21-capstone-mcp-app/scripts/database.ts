import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { Client } from "pg";
import { z } from "zod";

const url = process.env.INVENTORY_ADMIN_DATABASE_URL;
if (!url || new URL(url).searchParams.get("sslmode") !== "verify-full") throw new Error("Set INVENTORY_ADMIN_DATABASE_URL in db/.env with sslmode=verify-full.");
const operation = z.enum(["migrate", "seed"]).parse(process.argv[2]);
const db = new Client({ connectionString: url, connectionTimeoutMillis: 8000 });
try {
  await db.connect();
  await db.query("BEGIN");
  if (operation === "migrate") {
    await db.query("SELECT pg_advisory_xact_lock(21021)");
    await db.query("CREATE TABLE IF NOT EXISTS public.inventory_schema_migrations (name text PRIMARY KEY, checksum text NOT NULL)");
    for (const name of (await readdir("db/migrations")).filter(file => file.endsWith(".sql")).sort()) {
      const sql = await readFile(`db/migrations/${name}`, "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const { rows: [previous] } = await db.query<{ checksum: string }>("SELECT checksum FROM public.inventory_schema_migrations WHERE name = $1", [name]);
      if (previous?.checksum === checksum) continue;
      if (previous) throw new Error(`Migration ${name} changed after application.`);
      await db.query(sql);
      await db.query("RESET ROLE");
      await db.query("INSERT INTO public.inventory_schema_migrations (name, checksum) VALUES ($1,$2)", [name, checksum]);
    }
  } else {
    const orgId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).parse(process.argv[3]);
    const profile = z.enum(["cedar", "maple"]).parse(process.argv[4]);
    const supplier = profile === "cedar" ? "Cedar Packaging" : "Maple Wholesale";
    const terms = profile === "cedar" ? "Pack sizes of ten. Check availability with the supplier before ordering." : "Pack sizes of five. Inspect all deliveries on arrival.";
    await db.query("SET LOCAL ROLE stockroom_migrator");
    await db.query("SELECT set_config('app.tenant_id',$1,true)", [orgId]);
    await db.query(`INSERT INTO inventory.suppliers VALUES ($1,'SUP-01',$2,$3,$4) ON CONFLICT DO NOTHING`, [orgId, supplier, profile === "cedar" ? 3 : 5, terms]);
    await db.query(`INSERT INTO inventory.products VALUES ($1,'BOX-10','Shipping cartons',8),($1,'TAPE-20','Packing tape',12),($1,'LABEL-30','Shipping labels',15) ON CONFLICT DO NOTHING`, [orgId]);
    await db.query(`INSERT INTO inventory.supplier_catalog VALUES ($1,'SUP-01','BOX-10',125.50),($1,'SUP-01','TAPE-20',65.00),($1,'SUP-01','LABEL-30',7.50) ON CONFLICT DO NOTHING`, [orgId]);
    await db.query(`INSERT INTO inventory.stock_movements (org_id,movement_id,sku,delta) VALUES
      ($1,'opening-box','BOX-10',$2),($1,'opening-tape','TAPE-20',31),($1,'opening-label','LABEL-30',45) ON CONFLICT DO NOTHING`, [orgId, profile === "cedar" ? 4 : 20]);
  }
  await db.query("COMMIT");
  console.log(operation === "migrate" ? "Inventory migrations applied." : "Fictional inventory seeded for the selected company.");
} catch (error) {
  await db.query("ROLLBACK").catch(() => undefined);
  throw error;
} finally {
  await db.end().catch(() => undefined);
}
