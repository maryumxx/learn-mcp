import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { expect, it, vi } from "vitest";
import { eventsExtensionId, registerEvents } from "../../src/event-tools";
import { tenantContext } from "../../src/tenant";
import type { ForTenant, TenantTransaction } from "../../src/tenant-db";
import type { UserState } from "../../src/user-state";

it("discovers poll events and refuses a cursor signed for another company", async () => {
  const version = "2026-07-28";
  const event = "order.created";
  const recordEventPoll = vi.fn(async () => {});
  const state = { recordEventPoll } as unknown as DurableObjectStub<UserState>;
  function forCompany(orgId: string) {
    const tenant = tenantContext.parse({ userId: "same-user", orgId, sessionId: "fixture", role: "member", tier: "shared", databaseBinding: "HYPERDRIVE" });
    const forTenant: ForTenant = async operation => operation({ query: async (_sql: string, values: unknown[]) => {
      expect(values.slice(0, 2)).toEqual([orgId, event]);
      return { rows: values.length === 2 ? [{ cursor: "15" }] : [] };
    } } as unknown as TenantTransaction);
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: "events-fixture", version: "1.0.0" });
      registerEvents(server, forTenant, tenant, state, "fixed-local-event-signing-key-for-tests");
      return server;
    }, { route: "/mcp" });
    return async (method: string, params: Record<string, unknown> = {}) => {
      const headers = new Headers({
        Host: "127.0.0.1:8802", "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": version, "Mcp-Method": method,
      });
      if (method === "events/poll") headers.set("Mcp-Name", event);
      const reply = await handler.fetch(new Request("http://127.0.0.1:8802/mcp", { method: "POST", headers, body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": { name: "events-test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": { extensions: { [eventsExtensionId]: {} } },
        } },
      }) }));
      return reply.json<{ result?: { cursor?: string }; error?: { message: string } }>();
    };
  }
  const a = forCompany("a-company");
  const b = forCompany("b-company");
  expect((await a("server/discover")).result).toMatchObject({ capabilities: { extensions: { [eventsExtensionId]: {} } } });
  expect((await a("events/list")).result).toMatchObject({ events: [{ name: event, delivery: ["poll"] }, { name: "sales.threshold_reached", delivery: ["poll"] }] });
  const start = await a("events/poll", { name: event, arguments: {}, cursor: null });
  expect(start.result, start.error?.message).toMatchObject({ resultType: "complete", events: [], cursor: expect.any(String) });
  const cursor = start.result?.cursor;
  expect((await b("events/poll", { name: event, arguments: {}, cursor })).error?.message).toContain("does not match");
  expect((await a("events/poll", { name: event, arguments: {}, cursor })).result).toMatchObject({ events: [], cursor });
  expect(recordEventPoll).toHaveBeenCalledTimes(2);
});
