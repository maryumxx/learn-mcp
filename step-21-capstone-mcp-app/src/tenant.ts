import { z } from "zod";
import { companyRole } from "./company.ts";
import { tenantDatabase } from "./tenant-db.ts";

const identity = {
  orgId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  userId: z.string().min(1),
  role: z.enum(["admin", "member"]),
  sessionId: z.string().min(1),
};

export const tenantContext = z.discriminatedUnion("tier", [
  z.object({ ...identity, tier: z.literal("shared"), databaseBinding: z.literal("HYPERDRIVE") }),
  z.object({ ...identity, tier: z.literal("enterprise"), databaseBinding: z.literal("ENTERPRISE_HYPERDRIVE") }),
]);

export type TenantContext = z.infer<typeof tenantContext>;
export const tenantEnvelope = z.object({ orgId: identity.orgId, userId: identity.userId.max(128), requestId: z.uuid() });
export type TenantEnvelope = z.infer<typeof tenantEnvelope>;

export async function resolveBackgroundTenant(db: D1Database, envelope: TenantEnvelope) {
  const row = await db.prepare(`SELECT m.role, t.tier, t.database_binding AS databaseBinding
    FROM tenants t LEFT JOIN member m ON m.organizationId = t.org_id AND m.userId = ?
    WHERE t.org_id = ?`).bind(envelope.userId, envelope.orgId)
    .first<{ role: string | null; tier: string; databaseBinding: string }>();
  if (!row) return null;
  const role = row.role === null ? null : companyRole(row.role);
  return { role, context: tenantContext.parse({ ...envelope, sessionId: "background", role: role ?? "member", tier: row.tier, databaseBinding: row.databaseBinding }) };
}

export async function resolveTenant(db: D1Database, sessionId: string, userId: string, orgId: string) {
  const row = await db.prepare(`SELECT s.expiresAt, m.role, t.tier, t.database_binding AS databaseBinding
    FROM session s
    LEFT JOIN member m ON m.userId = s.userId AND m.organizationId = s.activeOrganizationId
    LEFT JOIN tenants t ON t.org_id = s.activeOrganizationId
    WHERE s.id = ? AND s.userId = ? AND s.activeOrganizationId = ?`)
    .bind(sessionId, userId, orgId).first<{ expiresAt: string | number; role: string | null; tier: string | null; databaseBinding: string | null }>();
  if (!row || !(new Date(row.expiresAt).getTime() > Date.now())) return { status: "invalid_session" } as const;
  if (!row.role) return { status: "removed" } as const;
  const parsed = tenantContext.safeParse({ sessionId, userId, orgId, role: companyRole(row.role), tier: row.tier, databaseBinding: row.databaseBinding });
  return parsed.success ? { status: "active", context: parsed.data } as const : { status: "unavailable" } as const;
}

export function tenantKey(tenant: Pick<TenantContext, "orgId">, ...parts: string[]) {
  return ["org", tenant.orgId, ...parts].map(part => encodeURIComponent(part)).join(":");
}

export function tenantObjectName(tenant: Pick<TenantContext, "orgId">, ...parts: string[]) {
  return tenantKey(tenant, ...parts);
}

type DatabaseBindings = {
  HYPERDRIVE?: Hyperdrive;
  ENTERPRISE_HYPERDRIVE?: Hyperdrive;
  LOCAL_DATABASE_URL?: string;
  LOCAL_ENTERPRISE_DATABASE_URL?: string;
};

export function routeTenantDatabase(bindings: DatabaseBindings, tenant: TenantContext, local: boolean) {
  const other = tenant.databaseBinding === "ENTERPRISE_HYPERDRIVE";
  const localUrl = other ? bindings.LOCAL_ENTERPRISE_DATABASE_URL : bindings.LOCAL_DATABASE_URL;
  return tenantDatabase(bindings[tenant.databaseBinding]?.connectionString ?? (local ? localUrl : undefined), tenant);
}
