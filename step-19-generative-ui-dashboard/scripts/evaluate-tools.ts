import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const evalCase = z.object({ id: z.string().regex(/^\d{2}$/), prompt: z.string().min(1).max(500), tool: z.string().nullable(),
  args: z.record(z.string(), z.unknown()), widget: z.string().startsWith("ui://").nullable() });
const general = process.argv.includes("--general");
const cases = z.array(evalCase).length(general ? 30 : 20).parse(JSON.parse(await readFile(general ? "evals/tool-selection.json" : "evals/dashboard.json", "utf8")));
if (new Set(cases.map(row => row.id)).size !== cases.length) throw new Error("Eval IDs must be unique.");

const toolsResult = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string(), annotations: z.object({ readOnlyHint: z.boolean() }),
  _meta: z.object({ ui: z.object({ resourceUri: z.string() }).optional() }).optional() })) }) });
const messagesResult = z.object({ content: z.array(z.looseObject({ type: z.string() })) });
const toolUse = z.object({ type: z.literal("mcp_tool_use"), name: z.string(), input: z.record(z.string(), z.unknown()) });
const protocolVersion = "2026-07-28";

if (!process.argv.includes("--live")) {
  console.log(`Validated ${cases.length} eval prompts. Pass --live for a staging run through the Claude API.`);
} else {
  await runLive();
}

async function runLive() {
  const { ANTHROPIC_API_KEY: apiKey, STOCKROOM_EVAL_MODEL: model, STOCKROOM_EVAL_URL: endpoint, STOCKROOM_EVAL_TOKEN: token } = process.env;
  if (!apiKey || !endpoint || !model || !token) throw new Error("Set ANTHROPIC_API_KEY, STOCKROOM_EVAL_MODEL, STOCKROOM_EVAL_URL, and STOCKROOM_EVAL_TOKEN.");
  const target = new URL(endpoint);
  if (target.protocol !== "https:" || target.pathname !== "/mcp" || target.search || target.username || target.password) throw new Error("Use the HTTPS staging MCP endpoint.");
  const minimum = Number(process.env.STOCKROOM_EVAL_MIN_RATE ?? "0.90");
  if (!(minimum > 0 && minimum <= 1)) throw new Error("The minimum pass rate must be between zero and one.");

  const toolsResponse = await fetch(target, { method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000), headers: {
    Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream", "Content-Type": "application/json",
    "MCP-Protocol-Version": protocolVersion, "Mcp-Method": "tools/list",
  }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: {
    "io.modelcontextprotocol/protocolVersion": protocolVersion,
    "io.modelcontextprotocol/clientInfo": { name: "stockroom-evals", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  } } }) });
  if (!toolsResponse.ok) throw new Error(`Could not list staging tools (HTTP ${toolsResponse.status}).`);
  const available = toolsResult.parse(await toolsResponse.json()).result.tools.filter(tool => tool.annotations.readOnlyHint);
  const readOnly = Object.fromEntries(available.map(tool => [tool.name, { enabled: true }]));
  for (const item of cases) {
    if (item.tool && !Object.hasOwn(readOnly, item.tool)) throw new Error(`Read-only eval tool missing: ${item.tool}`);
  }

  const output = ["# Claude API selection results", "", "Widget matches compare the staging tool's registered resource. Host rendering requires a manual pass.", "",
    "| Case | Expected tool | Selected tools | Widget registration | Result |", "| --- | --- | --- | --- | --- |"];
  let passes = 0;
  for (const item of cases) {
    try {
      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(90_000), headers: {
          "x-api-key": apiKey, "anthropic-version": "2023-06-01", "anthropic-beta": "mcp-client-2025-11-20", "Content-Type": "application/json",
        }, body: JSON.stringify({ model, max_tokens: 300, messages: [{ role: "user", content: item.prompt }],
          mcp_servers: [{ type: "url", name: "stockroom", url: target.href, authorization_token: token }],
          tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false }, configs: readOnly }],
        }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const used = messagesResult.parse(await response.json()).content.filter(block => block.type === "mcp_tool_use").map(block => toolUse.parse(block));
      const match = used.find(call => call.name === item.tool && Object.entries(item.args).every(([key, value]) => isDeepStrictEqual(call.input[key], value)));
      const currentWidget = available.find(tool => tool.name === item.tool)?._meta?.ui?.resourceUri ?? null;
      const widgetMatches = currentWidget === item.widget;
      const pass = (item.tool ? Boolean(match) : used.length === 0) && widgetMatches;
      passes += Number(pass);
      const names = used.map(call => available.some(tool => tool.name === call.name) ? call.name : "other").join(", ");
      output.push(`| ${item.id} | ${item.tool ?? "None"} | ${names || "None"} | ${widgetMatches ? "Matched" : "Different"} | ${pass ? "Pass" : "Fail"} |`);
    } catch {
      output.push(`| ${item.id} | ${item.tool ?? "None"} | Unavailable | Pending | Request failed |`);
    }
  }
  const rate = passes / cases.length;
  output.push("", `Passed ${passes}/${cases.length}. Minimum: ${Math.round(minimum * 100)}%.`, "");
  await writeFile("evals/CLAUDE-API-RESULTS.md", output.join("\n"));
  console.log(`Claude API selection passed ${passes}/${cases.length}.`);
  if (rate < minimum) process.exitCode = 1;
}
