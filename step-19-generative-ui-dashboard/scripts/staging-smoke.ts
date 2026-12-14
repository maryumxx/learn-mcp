import assert from "node:assert/strict";
import { z } from "zod";

const config = z.object({ STOCKROOM_EVAL_URL: z.url(), STOCKROOM_STAGING_TOKEN_A: z.string().min(20), STOCKROOM_STAGING_TOKEN_B: z.string().min(20),
  STOCKROOM_STAGING_ORDER_A: z.string().min(1), STOCKROOM_STAGING_ORDER_B: z.string().min(1) }).parse(process.env);
const endpoint = new URL(config.STOCKROOM_EVAL_URL);
assert(endpoint.protocol === "https:" && endpoint.pathname === "/mcp" && !endpoint.search, "Expected the staging HTTPS /mcp endpoint.");
assert.notEqual(config.STOCKROOM_STAGING_ORDER_A, config.STOCKROOM_STAGING_ORDER_B, "Use a distinct fictional order in each company.");
const version = "2026-07-28";
const result = z.object({ result: z.object({ isError: z.boolean().optional(), structuredContent: z.object({ orders: z.array(z.object({ orderId: z.string() })) }) }) });

async function list(token: string, orderId: string) {
  const response = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000), headers: {
    Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream", "Content-Type": "application/json",
    "MCP-Protocol-Version": version, "Mcp-Method": "tools/call", "Mcp-Name": "list_orders",
  }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_orders", arguments: { orderId }, _meta: {
    "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientInfo": { name: "staging-smoke", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  } } }) });
  if (!response.ok) throw new Error(`Staging order lookup returned HTTP ${response.status}.`);
  const payload = result.safeParse(await response.json());
  if (!payload.success || payload.data.result.isError) throw new Error("Staging returned no valid orders response.");
  return payload.data.result.structuredContent.orders;
}

const checks = await Promise.all([
  list(config.STOCKROOM_STAGING_TOKEN_A, config.STOCKROOM_STAGING_ORDER_A), list(config.STOCKROOM_STAGING_TOKEN_B, config.STOCKROOM_STAGING_ORDER_B),
  list(config.STOCKROOM_STAGING_TOKEN_A, config.STOCKROOM_STAGING_ORDER_B), list(config.STOCKROOM_STAGING_TOKEN_B, config.STOCKROOM_STAGING_ORDER_A),
]);
assert(checks[0].length === 1 && checks[1].length === 1, "Each staging company must see its own fixture order.");
assert(checks[2].length === 0 && checks[3].length === 0, "A staging company could see another company's order.");
console.log("Both staging companies can see their own order and cannot see the other company's order.");
