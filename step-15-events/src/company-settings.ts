import { z } from "zod";
import { tenantKey, type TenantContext } from "./tenant";
import type { ForTenant } from "./tenant-db";

export const companySettings = z.strictObject({
  currency: z.enum(["PKR", "USD", "EUR", "GBP"]),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  salesThreshold: z.number().int().min(0).max(1_000_000_000),
});

type CompanySettings = z.infer<typeof companySettings>;
const defaults: CompanySettings = { currency: "PKR", fiscalYearStartMonth: 1, salesThreshold: 0 };
const settingsColumns = `currency, fiscal_year_start_month AS "fiscalYearStartMonth", sales_threshold AS "salesThreshold"`;

export async function getCompanySettings(cache: KVNamespace, tenant: TenantContext, forTenant: ForTenant) {
  const key = tenantKey(tenant, "settings");
  const cached = await cache.get(key, "json").catch(() => null);
  const valid = companySettings.safeParse(cached);
  if (valid.success) return valid.data;
  const { rows } = await forTenant(db => db.query(`SELECT ${settingsColumns} FROM sales.company_settings WHERE org_id = $1`, [tenant.orgId]));
  const settings = companySettings.parse(rows[0] ?? defaults);
  // KV is a short-lived display cache. Enforcement should read the authoritative database.
  await cache.put(key, JSON.stringify(settings), { expirationTtl: 60 }).catch(() => undefined);
  return settings;
}

export async function saveCompanySettings(cache: KVNamespace, tenant: TenantContext, forTenant: ForTenant, value: CompanySettings) {
  await forTenant(db => db.query(`INSERT INTO sales.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold)
    VALUES ($1, $2, $3, $4) ON CONFLICT (org_id) DO UPDATE SET currency = EXCLUDED.currency,
    fiscal_year_start_month = EXCLUDED.fiscal_year_start_month, sales_threshold = EXCLUDED.sales_threshold`,
  [tenant.orgId, value.currency, value.fiscalYearStartMonth, value.salesThreshold]), "write");
  await cache.delete(tenantKey(tenant, "settings")).catch(() => undefined);
  return value;
}
