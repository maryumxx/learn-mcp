import policies from "../fixtures/sales-policies.json" with { type: "json" };
import products from "../fixtures/product-descriptions.json" with { type: "json" };
import { z } from "zod";

const tier = z.enum(["shared", "enterprise"]);
const name = tier.parse(process.argv[2]);
if (process.argv[3] !== "--confirm-replace") throw new Error("Run with --confirm-replace after reviewing the fictional fixtures and the target company. Existing policy and product descriptions may be replaced.");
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
  const result = await response.json() as { error?: unknown; result?: { isError?: boolean; structuredContent?: Record<string, unknown> } };
  if (!response.ok || result.error || !result.result || result.result.isError) throw new Error(`The fixture loader could not finish ${tool} (HTTP ${response.status}).`);
  return result.result.structuredContent;
}

async function replace(tool: string, args: object) {
  const pending = await call(tool, args);
  if (pending?.confirmationRequired !== true || pending.phrase !== "REPLACE" || typeof pending.confirmationToken !== "string") {
    throw new Error(`Expected a replacement confirmation from ${tool}. Confirm that the URL points to Step 16 or later.`);
  }
  await call(tool, { ...args, confirmation: { token: pending.confirmationToken, phrase: pending.phrase } });
}

await replace("add_policy_document", policies[name]);
for (const product of products) await replace("index_product_description", product);
console.log(`Indexed the ${name} fictional policy and product descriptions in the connected company.`);
