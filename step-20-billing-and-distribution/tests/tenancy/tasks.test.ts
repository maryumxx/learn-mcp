import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { expect, it, vi } from "vitest";
import { registerReportTasks, reportTaskTool, taskExtensionId } from "../../src/report-tasks";
import type { ReportRun, ReportState } from "../../src/report-data";
import { tenantContext } from "../../src/tenant";
import type { ForTenant, TenantTransaction } from "../../src/tenant-db";

it("negotiates Tasks, refuses a foreign task and terminates an owned run", async () => {
  const version = "2026-07-28";
  let taskId = "";
  const created = new Date("2026-12-08T00:00:00Z");
  let state: ReportState = "reading";
  const terminate = vi.fn(async () => {});
  const workflow = {
    create: vi.fn(async () => ({ id: taskId })), get: vi.fn(async () => ({ terminate, status: async () => ({ status: "running" }) })),
  } as unknown as Workflow<ReportRun>;

  function forCompany(orgId: string) {
    const tenant = tenantContext.parse({ userId: "same-user", orgId, sessionId: "fixture", role: "member", tier: "shared", databaseBinding: "HYPERDRIVE" });
    const database: ForTenant = async operation => operation({ query: async (sql: string, values: string[]) => {
      expect(values[0]).toBe(orgId);
      if (orgId !== "local-a") return { rows: [], rowCount: 0 };
      if (sql.includes("INSERT INTO sales.reports")) {
        if (taskId) return { rows: [] };
        taskId = values[1];
        return { rows: [{ run_id: taskId }] };
      }
      if (sql.includes("SELECT run_id")) return { rows: [{ run_id: taskId }] };
      if (sql.includes("UPDATE sales.reports")) { state = "cancelled"; return { rowCount: 1 }; }
      return { rows: [{ report_year: 2026, through_year: null, state, reason: null, summary: null, created_at: created, updated_at: created }] };
    } } as unknown as TenantTransaction);
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: "report-tasks-fixture", version: "1.0.0" });
      registerReportTasks(server, workflow, database, tenant, true, {} as D1Database, async () => null, async () => true);
      return server;
    }, { route: "/mcp" });
    return async (method: string, params: Record<string, unknown> = {}, negotiated = true) => {
      const headers = new Headers({
        Host: "127.0.0.1:8806", "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": version, "Mcp-Method": method,
      });
      if (method === "tools/call") headers.set("Mcp-Name", reportTaskTool);
      if (method.startsWith("tasks/")) headers.set("Mcp-Name", String(params.taskId));
      const reply = await handler.fetch(new Request("http://127.0.0.1:8806/mcp", { method: "POST", headers, body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": { name: "tasks-test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": negotiated ? { extensions: { [taskExtensionId]: {} } } : {},
        } },
      }) }));
      return reply.json<{ result?: unknown; error?: { message: string } }>();
    };
  }

  const a = forCompany("local-a");
  const b = forCompany("local-b");
  expect((await a("server/discover")).result).toMatchObject({ capabilities: { extensions: { [taskExtensionId]: {} } } });
  const started = await a("tools/call", { name: reportTaskTool, arguments: { year: 2026 } });
  expect(started.result, started.error?.message).toMatchObject({ resultType: "task", taskId, status: "working" });
  const fallback = await a("tools/call", { name: reportTaskTool, arguments: { year: 2026 } }, false);
  expect(fallback.result, fallback.error?.message).toMatchObject({ resultType: "complete", structuredContent: { runId: taskId } });
  const status = await a("tasks/get", { taskId });
  expect(status.result, status.error?.message).toMatchObject({ resultType: "complete", taskId, status: "working" });
  expect((await b("tasks/get", { taskId })).error?.message).toContain("could not be found");
  expect((await b("tasks/cancel", { taskId })).error?.message).toContain("could not be found");
  expect(terminate).not.toHaveBeenCalled();
  expect((await a("tasks/cancel", { taskId })).result).toMatchObject({ resultType: "complete" });
  expect(terminate).toHaveBeenCalledTimes(1);
  expect((await a("tasks/get", { taskId })).result).toMatchObject({ taskId, status: "cancelled" });
});
