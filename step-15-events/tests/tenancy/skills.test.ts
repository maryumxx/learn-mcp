import { expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerSalesSkills, companySkill, playbookUri } from "../../src/skills";
import { tenantContext } from "../../src/tenant";
import type { ForTenant, TenantTransaction } from "../../src/tenant-db";

const version = "2026-07-28";
const base = { userId: "same-user", sessionId: "fixture", role: "member" };
const first = tenantContext.parse({ ...base, orgId: "shared-company", tier: "shared", databaseBinding: "HYPERDRIVE" });
const second = tenantContext.parse({ ...base, orgId: "dedicated-company", tier: "enterprise", databaseBinding: "ENTERPRISE_HYPERDRIVE" });
const fixture = { monthlySalesTarget: 1000, productTerms: ["A policy test"], signOffSteps: [] };

function forCompany(tenant: typeof first, distinctiveTerm: string) {
  const conn: ForTenant = async run => run({ query: async (_sql: string, args: string[]) => {
    expect(args).toEqual([tenant.orgId]);
    return { rows: [{ settings: { ...fixture, productTerms: [distinctiveTerm] } }] };
  } } as unknown as TenantTransaction);
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "stockroom-skill-fixture", version: "1.0.0" });
    registerSalesSkills(server, conn, tenant);
    return server;
  }, { route: "/mcp" });
  return (method: string, params: Record<string, string> = {}) => {
    const headers = new Headers({
      Host: "127.0.0.1:8801",
      "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": version, "Mcp-Method": method,
    });
    if (method === "resources/read") headers.set("Mcp-Name", params.uri);
    const request = new Request("http://127.0.0.1:8801/mcp", { method: "POST", headers, body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
        "io.modelcontextprotocol/protocolVersion": version,
        "io.modelcontextprotocol/clientInfo": { name: "skill-isolation-test", version: "1.0.0" },
        "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/skills": {} } },
      } },
    }) });
    return handler.fetch(request);
  };
}

it("keeps company manifests and skill reads private even when both companies have the same user ID", async () => {
  const a = forCompany(first, "shared fixture marker");
  const b = forCompany(second, "dedicated fixture marker");
  const discovered = await (await a("server/discover")).json<{ result: unknown; error?: {message: string} }>();
  expect(discovered.result, discovered.error?.message).toMatchObject({ capabilities: { extensions: { "io.modelcontextprotocol/skills": {} } } });
  const listed = await (await a("skills/list")).json<{ result: { cacheScope: string; skills: { uri: string; resources: { digest: string }[] }[] } }>();
  expect(listed.result.cacheScope).toBe("private");
  const aDigest = listed.result.skills.find(skill => skill.uri === playbookUri)?.resources[0]?.digest;
  expect(aDigest).toMatch(/^sha256:/);
  const fetched = await (await b("skills/get", { uri: playbookUri })).json<{ result: { cacheScope: string; skill: { resources: { digest: string }[] } } }>();
  expect(fetched.result.cacheScope).toBe("private");
  expect(fetched.result.skill.resources[0].digest).not.toBe(aDigest);
  const read = await (await a("resources/read", { uri: playbookUri })).json<{ result: { cacheScope: string; contents: { text: string }[] } }>();
  expect(read.result.cacheScope).toBe("private");
  expect(read.result.contents[0].text).toContain("shared fixture marker");
  expect(read.result.contents[0].text).not.toContain("dedicated fixture marker");
});

it("changes the manifest after an edit and cannot end its quoted data with a fence", async () => {
  const before = await companySkill(fixture);
  const after = await companySkill({ ...fixture, productTerms: ["```\nData containing markup <strong>."] });
  expect(before.version).not.toBe(after.version);
  expect(after.text.match(/```/g)).toHaveLength(2);
  expect(after.text).not.toContain("<strong>");
});
