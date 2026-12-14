import type { McpServer } from "@modelcontextprotocol/server";
import { makeSignature } from "better-auth/crypto";
import { z } from "zod";
import { createAuth, type AuthSettings } from "./auth";
import { companyRole, listCompanies } from "./company";
import { confirmableOutput, confirmationField, type ConfirmAction } from "./confirmation";
import { companySettings, getCompanySettings, saveCompanySettings } from "./company-settings";
import { failure, readOnly, success } from "./sales-tools";
import type { TenantContext } from "./tenant";
import type { ForTenant } from "./tenant-db";

export const companyWriteTools = ["update_company_settings", "invite_member", "remove_member"] as const;

const memberInput = z.strictObject({
  limit: z.number().int().min(1).max(25).optional().describe("Company members per page. Defaults to 10."),
  offset: z.number().int().nonnegative().safe().optional().describe("The nextOffset from the previous page."),
});
const memberList = z.object({
  members: z.array(z.object({ name: z.string(), role: z.enum(["admin", "member"]) })),
  nextOffset: z.number().int().nullable(),
});

const emailInput = z.strictObject({ email: z.email().max(254) });
const companyList = z.object({ companies: z.array(z.object({ name: z.string(), active: z.boolean() })), reconnectInstructions: z.string() });
const mutation = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

// Better Auth's organization APIs use browser sessions. Reuse only the session
// identified by the verified MCP token, and keep the internal cookie in this request.
async function organizationSession(settings: AuthSettings, tenant: TenantContext) {
  const session = await settings.db.prepare(`SELECT token, expiresAt FROM session
    WHERE id = ? AND userId = ? AND activeOrganizationId = ?`).bind(tenant.sessionId, tenant.userId, tenant.orgId)
    .first<{ token: string; expiresAt: string | number }>();
  if (!session || !(new Date(session.expiresAt).getTime() > Date.now())) throw new Error("The company session expired.");
  const auth = createAuth(settings);
  const context = await auth.$context;
  const signature = await makeSignature(session.token, context.secret);
  const cookie = encodeURIComponent(`${session.token}.${signature}`);
  return { auth, headers: new Headers({ Cookie: `${context.authCookies.sessionToken.name}=${cookie}` }) };
}

export function registerCompanyTools(server: McpServer, settings: AuthSettings, cache: KVNamespace, tenant: TenantContext, dbForTenant: ForTenant, canWrite: boolean, confirm: ConfirmAction) {
  const { db, origin } = settings;
  const mayManage = tenant.role === "admin" && canWrite;
  const deny = () => failure("403 Forbidden. Company administration requires an admin and sales:write permission.");

  server.registerTool("list_company_members", {
    title: "List members of your company",
    description: "List member names and roles in your connected company. Available to company admins only.",
    inputSchema: memberInput,
    outputSchema: memberList,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async ({ limit = 10, offset = 0 }) => {
    if (tenant.role !== "admin") {
      return {
        isError: true,
        content: [{ type: "text", text: "403 Forbidden. Only company admins can list members." }],
      };
    }

    const { results } = await db.prepare(`SELECT u.name, m.role FROM member m
      JOIN user u ON u.id = m.userId WHERE m.organizationId = ? ORDER BY m.id LIMIT ? OFFSET ?`)
      .bind(tenant.orgId, limit + 1, offset).all<{ name: string; role: string }>();
    const members = results.slice(0, limit).map(({ name, role }) => ({ name, role: companyRole(role) }));
    const data = { members, nextOffset: results.length > limit ? offset + limit : null };
    const text = members.map(member => `${member.name} (${member.role})`).join("\n");
    return {
      content: [{ type: "text", text: text || "No members on this page." }],
      structuredContent: data,
    };
  });

  server.registerTool("list_my_companies", {
    title: "List companies you belong to",
    description: "List your company names and show which company this connection uses.",
    inputSchema: z.strictObject({}), outputSchema: companyList, annotations: readOnly,
  }, async () => {
    const companies = (await listCompanies(db, tenant.userId)).map(({ id, name }) => ({ name, active: id === tenant.orgId }));
    const reconnectInstructions = "Reconnect the plugin and select a different company to work there.";
    return success(reconnectInstructions, companyList.parse({ companies, reconnectInstructions }));
  });

  server.registerTool("get_company_settings", {
    title: "Read company settings",
    description: "Show the current company's reporting currency, fiscal year start month and sales threshold.",
    inputSchema: z.strictObject({}), outputSchema: companySettings, annotations: readOnly,
  }, async () => {
    try {
      return success("Read the settings for this company.", await getCompanySettings(cache, tenant, dbForTenant));
    } catch {
      return failure("Could not read company settings. Try again or ask the Worker owner to check the database.");
    }
  });

  server.registerTool(companyWriteTools[0], {
    title: "Update company settings",
    description: "Replace the connected company's settings. Fiscal year start month is 1 for January through 12 for December. Admins only.",
    inputSchema: companySettings, outputSchema: companySettings, annotations: { ...mutation, idempotentHint: true },
  }, async value => {
    if (!mayManage) return deny();
    try {
      return success("Updated company settings.", await saveCompanySettings(cache, tenant, dbForTenant, value));
    } catch {
      return failure("Could not save company settings. Retry with the same settings.");
    }
  });

  server.registerTool(companyWriteTools[1], {
    title: "Invite a company member",
    description: "Create an invitation for an email address in the connected company. Admins only. Returns a private link for the recipient.",
    inputSchema: emailInput,
    outputSchema: z.object({ email: z.email(), invitationUrl: z.url() }),
    annotations: mutation,
  }, async ({ email }) => {
    if (!mayManage) return deny();
    try {
      const { auth, headers } = await organizationSession(settings, tenant);
      const invitation = await auth.api.createInvitation({ headers, body: { email, role: "member", organizationId: tenant.orgId } });
      const invitationUrl = new URL("/invite", origin);
      invitationUrl.searchParams.set("id", invitation.id);
      return success("Created an invitation. Share the link privately with the recipient.", { email: invitation.email, invitationUrl: invitationUrl.href });
    } catch {
      return failure("Could not invite this address. Check the address and whether it already has an invitation or membership.");
    }
  });

  server.registerTool(companyWriteTools[2], {
    title: "Remove a company member",
    description: "Remove an existing member by email from the connected company. Admins only. This ends their company access immediately.",
    inputSchema: emailInput.extend({ confirmation: confirmationField }),
    outputSchema: confirmableOutput(z.object({ removed: z.literal(true) })),
    annotations: { ...mutation, destructiveHint: true },
  }, async ({ email, confirmation }, ctx) => {
    if (!mayManage) return deny();
    try {
      const member = await db.prepare(`SELECT m.userId FROM member m JOIN user u ON u.id = m.userId
        WHERE m.organizationId = ? AND lower(u.email) = lower(?)`).bind(tenant.orgId, email).first<{ userId: string }>();
      if (!member || member.userId === tenant.userId) return failure("No removable company member found for that address.");
      const approval = await confirm(ctx, { tool: companyWriteTools[2], args: { email: email.toLowerCase(), member: member.userId },
        summary: `Remove company access for ${email}?`, phrase: "REMOVE" }, confirmation);
      if (approval) return approval;
      const { auth, headers } = await organizationSession(settings, tenant);
      await auth.api.removeMember({ headers, body: { memberIdOrEmail: email.toLowerCase(), organizationId: tenant.orgId } });
      return success("Removed the company member.", { removed: true as const });
    } catch {
      return failure("No removable company member found for that address.");
    }
  });
}
