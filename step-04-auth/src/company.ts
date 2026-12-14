export type MemberIdentity = { userId: string; orgId: string; role: "admin" | "member" };

export function companyRole(value: string): MemberIdentity["role"] {
  const roles = value.split(",");
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

export async function findMembership(db: D1Database, userId: string, orgId: string): Promise<MemberIdentity | null> {
  const membership = await db.prepare(`SELECT role FROM member WHERE userId = ? AND organizationId = ?`)
    .bind(userId, orgId).first<{ role: string }>();
  if (!membership) return null;

  return { userId, orgId, role: companyRole(membership.role) };
}

export async function sessionIsActive(db: D1Database, sessionId: string, userId: string, orgId: string) {
  const expiry = await db.prepare(`SELECT expiresAt FROM session
    WHERE id = ? AND userId = ? AND activeOrganizationId = ?`)
    .bind(sessionId, userId, orgId).first<string | number>("expiresAt");
  return expiry !== null && new Date(expiry).getTime() > Date.now();
}

export async function listCompanies(db: D1Database, userId: string) {
  const { results } = await db.prepare(`SELECT o.id, o.name FROM organization o
    JOIN member m ON m.organizationId = o.id WHERE m.userId = ? ORDER BY o.name, o.id`)
    .bind(userId).all<{ id: string; name: string }>();
  return results;
}

export async function selectCompany(db: D1Database, sessionId: string, userId: string, orgId: string) {
  // Keep the consent reference stable if the same browser signs in from two tabs.
  const selected = await db.prepare(`UPDATE session SET activeOrganizationId = ?
    WHERE id = ? AND userId = ? AND (activeOrganizationId IS NULL OR activeOrganizationId = ?)
      AND EXISTS (SELECT 1 FROM member WHERE organizationId = ? AND userId = ?)
    RETURNING activeOrganizationId`)
    .bind(orgId, sessionId, userId, orgId, orgId, userId).first<string>("activeOrganizationId");
  return selected === orgId;
}

export async function activeCompany(db: D1Database, sessionId: string, userId: string) {
  return db.prepare(`SELECT o.id, o.name FROM session s
    JOIN organization o ON o.id = s.activeOrganizationId
    JOIN member m ON m.organizationId = o.id AND m.userId = s.userId
    WHERE s.id = ? AND s.userId = ?`).bind(sessionId, userId).first<{ id: string; name: string }>();
}
