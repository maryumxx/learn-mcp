import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

const protocolVersion = "2026-07-28";

function sendMcpRequest(
  id: number,
  method: "tools/list" | "tools/call",
  tool?: { name: string; arguments: Record<string, string> },
) {
  const headers = new Headers({
    // The in-process fetch lacks the Host header an HTTP client sends.
    Host: "localhost",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": protocolVersion,
    "Mcp-Method": method,
  });
  if (tool) headers.set("Mcp-Name", tool.name);

  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...tool,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": protocolVersion,
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-tests", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

it("lists the two Stockroom tools", async () => {
  const response = await sendMcpRequest(1, "tools/list");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    id: 1,
    result: { tools: [{ name: "greet" }, { name: "get_time" }] },
  });
});

it("keeps 20 concurrent greet requests separate", async () => {
  const names = Array.from({ length: 20 }, (_, index) => `Stockroom learner ${index + 1}`);

  await Promise.all(names.map(async (name, index) => {
    const id = index + 1;
    const response = await sendMcpRequest(id, "tools/call", { name: "greet", arguments: { name } });
    const greeting = `Hello, ${name}! Welcome to Stockroom.`;

    expect(response.status).toBe(200);
    expect(response.headers.has("Mcp-Session-Id")).toBe(false);
    expect(await response.json()).toMatchObject({
      id,
      result: {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      },
    });
  }));
});

it.each([
  { requestedTimezone: undefined, timezone: "UTC" },
  { requestedTimezone: "Asia/Karachi", timezone: "Asia/Karachi" },
])("reports the current time in $timezone", async ({ requestedTimezone, timezone }) => {
  const args: Record<string, string> = requestedTimezone ? { timezone: requestedTimezone } : {};
  const beforeCall = Date.now();
  const response = await sendMcpRequest(1, "tools/call", { name: "get_time", arguments: args });
  expect(response.status).toBe(200);
  const body = await response.json<{ result: { structuredContent: { utcTime: string } } }>();

  expect(body).toMatchObject({
    id: 1,
    result: { structuredContent: { timezone, localTime: expect.any(String) } },
  });
  const timestamp = Date.parse(body.result.structuredContent.utcTime);
  expect(timestamp).toBeGreaterThanOrEqual(beforeCall);
  expect(timestamp).toBeLessThanOrEqual(Date.now());
});

it("returns a recoverable error for an unknown time zone", async () => {
  const response = await sendMcpRequest(1, "tools/call", {
    name: "get_time",
    arguments: { timezone: "Mars/Olympus" },
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    id: 1,
    result: { isError: true, content: [{ type: "text", text: expect.stringContaining("IANA") }] },
  });
});
