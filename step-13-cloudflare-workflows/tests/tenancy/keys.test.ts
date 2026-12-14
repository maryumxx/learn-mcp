import { expect, it } from "vitest";
import { routeTenantDatabase, tenantContext, tenantKey, tenantObjectName } from "../../src/tenant";

const shared = tenantContext.parse({ orgId: "shared-company", userId: "fixture", sessionId: "session", role: "member", tier: "shared", databaseBinding: "HYPERDRIVE" });
const enterprise = tenantContext.parse({ orgId: "enterprise-company", userId: "fixture", sessionId: "session", role: "member", tier: "enterprise", databaseBinding: "ENTERPRISE_HYPERDRIVE" });

it("names company settings and objects using the verified company's key prefix", () => {
  expect(tenantKey(shared, "settings")).toBe("org:shared-company:settings");
  expect(tenantKey(shared, "settings")).not.toBe(tenantKey(enterprise, "settings"));
  expect(tenantObjectName(shared, "draft", "one")).toBe("org:shared-company:draft:one");
  expect(tenantKey(shared, "draft:one")).not.toBe(tenantKey(shared, "draft", "one"));
});

it("rejects an inconsistent tier and refuses a missing dedicated binding", async () => {
  expect(tenantContext.safeParse({ ...enterprise, databaseBinding: "HYPERDRIVE" }).success).toBe(false);
  const forTenant = routeTenantDatabase({ LOCAL_DATABASE_URL: "postgresql://placeholder/example" }, enterprise, true);
  await expect(forTenant(async () => null)).rejects.toThrow("database binding is missing");
});
