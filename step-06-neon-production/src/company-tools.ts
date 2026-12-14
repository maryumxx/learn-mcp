import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { companyRole, type MemberIdentity } from "./company";

const memberInput = z.strictObject({
  limit: z.number().int().min(1).max(25).optional().describe("Company members per page. Defaults to 10."),
  offset: z.number().int().nonnegative().safe().optional().describe("The nextOffset from the previous page."),
});
const memberList = z.object({
  members: z.array(z.object({ name: z.string(), role: z.enum(["admin", "member"]) })),
  nextOffset: z.number().int().nullable(),
});

export function registerCompanyTools(server: McpServer, db: D1Database, identity: MemberIdentity) {
  server.registerTool("list_company_members", {
    title: "List members of your company",
    description: "List member names and roles in your connected company. Available to company admins only.",
    inputSchema: memberInput,
    outputSchema: memberList,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async ({ limit = 10, offset = 0 }) => {
    if (identity.role !== "admin") {
      return {
        isError: true,
        content: [{ type: "text", text: "403 Forbidden. Only company admins can list members." }],
      };
    }

    const { results } = await db.prepare(`SELECT u.name, m.role FROM member m
      JOIN user u ON u.id = m.userId WHERE m.organizationId = ? ORDER BY m.id LIMIT ? OFFSET ?`)
      .bind(identity.orgId, limit + 1, offset).all<{ name: string; role: string }>();
    const members = results.slice(0, limit).map(({ name, role }) => ({ name, role: companyRole(role) }));
    const data = { members, nextOffset: results.length > limit ? offset + limit : null };
    const text = members.map(member => `${member.name} (${member.role})`).join("\n");
    return {
      content: [{ type: "text", text: text || "No members on this page." }],
      structuredContent: data,
    };
  });
}
