import policies from "../fixtures/sales-policies.json" with { type: "json" };
import products from "../fixtures/product-descriptions.json" with { type: "json" };
import { z } from "zod";

const tier = z.enum(["shared", "enterprise"]);
const name = tier.parse(process.argv[2]);
const endpoint = process.env.STOCKROOM_MCP_URL;
const token = process.env.STOCKROOM_ACCESS_TOKEN;
if (!endpoint || !token) throw new Error("Set STOCKROOM_MCP_URL and a short-lived admin STOCKROOM_ACCESS_TOKEN.");
const target = new URL(endpoint);
if (target.pathname !== "/mcp" || !(target.protocol === "https:" || ["localhost", "127.0.0.1"].includes(target.hostname))) {
  throw new Error("Use this step's authenticated /mcp endpoint.");
}
const protocolVersion = "2026-07-28";
async function call(tool: string, args: object) {
  const response = await fetch(target, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream", "Content-Type": "application/json",
      "MCP-Protocol-Version": protocolVersion, "Mcp-Method": "tools/call", "Mcp-Name": tool,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args, _meta: {
      "io.modelcontextprotocol/protocolVersion": protocolVersion,
      "io.modelcontextprotocol/clientInfo": { name: "stockroom-fixture-loader", version: "1.0.0" },
      "io.modelcontextprotocol/clientCapabilities": {},
    } } }),
  });
  const result = await response.json() as { error?: unknown; result?: { isError?: boolean } };
  if (!response.ok || result.error || !result.result || result.result.isError) throw new Error(`The fixture loader could not finish ${tool} (HTTP ${response.status}).`);
}

await call("add_policy_document", policies[name]);
for (const product of products) await call("index_product_description", product);
console.log(`Indexed the ${name} fictional policy and product descriptions in the connected company.`);
