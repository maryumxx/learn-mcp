import type { McpServer } from "@modelcontextprotocol/server";
import { makeSignature } from "better-auth/crypto";
import { z } from "zod";
import { createAuth, type AuthSettings } from "./auth";
import type { TenantContext } from "./tenant";
import { failure, success } from "./tool-results";

export const inviteStaffTool = "invite_inventory_staff";

export function registerInventoryMembers(server: McpServer, settings: AuthSettings, tenant: TenantContext, canWrite: boolean) {
  server.registerTool(inviteStaffTool, {
    title: "Invite inventory staff", description: "Give a staff member an invitation link for this company. Only managers can create an invitation.",
    inputSchema: z.strictObject({ email: z.email().max(254) }), outputSchema: z.object({ invitationUrl: z.url() }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ email }) => {
    if (!canWrite || tenant.role !== "admin") return failure("A company manager with inventory:write must invite staff.");
    try {
      const session = await settings.db.prepare(`SELECT token, expiresAt FROM session WHERE id = ? AND userId = ? AND activeOrganizationId = ?`)
        .bind(tenant.sessionId, tenant.userId, tenant.orgId).first<{ token: string; expiresAt: number | string }>();
      if (!session || new Date(session.expiresAt).getTime() <= Date.now()) return failure("Reconnect to invite staff.");
      const auth = createAuth(settings);
      const context = await auth.$context;
      const cookie = encodeURIComponent(`${session.token}.${await makeSignature(session.token, context.secret)}`);
      const invitation = await auth.api.createInvitation({ headers: new Headers({ Cookie: `${context.authCookies.sessionToken.name}=${cookie}` }),
        body: { email, role: "member", organizationId: tenant.orgId } });
      const invitationUrl = new URL("/invite", settings.origin);
      invitationUrl.searchParams.set("id", invitation.id);
      return success("Invitation created. Share the link privately with the recipient.", { invitationUrl: invitationUrl.href });
    } catch { return failure("Could not invite this address. Review existing invitations and try again."); }
  });
}
