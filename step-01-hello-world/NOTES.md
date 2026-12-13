# Step 01 — Stockroom’s first MCP server

**Live MCP URL** `https://learn-mcp-step-01.maryumxx-mcp-bootcamp.workers.dev/mcp`

## Run locally

From `step-01-hello-world`, run `npm ci`, `npm run typecheck`, and `npm run dev`. The local Streamable HTTP endpoint is `http://127.0.0.1:8787/mcp`.

`greet` takes a `name` and returns a Stockroom greeting. `get_time` accepts an optional IANA time zone and uses UTC by default.

## Verify

`npm run typecheck` and `npm test` passed. The five Workers runtime tests list both tools, check 20 concurrent greetings, verify UTC and Asia/Karachi time results, and check the error message for an unknown time zone.

With Wrangler running locally, requests to `/mcp` listed both tools, returned `Hello, Stockroom! Welcome to Stockroom.` from `greet`, and returned the current time in `Asia/Karachi` from `get_time`.

The Worker reuses its HTTP handler and creates a fresh `McpServer` for each request. Reusing one server would make concurrent HTTP exchanges compete for the same transport and request state.

## Deploy and connect

Wrangler deployed `learn-mcp-step-01` to the **Panaversity MCP Bootcamp** Cloudflare Free account. To redeploy from this checkout, use `npm run deploy -- --profile panaversity-mcp-bootcamp`.

Public HTTPS verification passed. `tools/list` returned `greet` and `get_time`, and both tool calls returned the expected results.

ChatGPT passed the `greet` check using the private **Stockroom MCP** plugin. With the sample name `Stockroom`, the chat showed the greeting activity and returned `Hello, Stockroom! Welcome to Stockroom.` The screenshot is in `chatgpt.png`.

Claude passed both checks on 13 December 2026: it called `greet` and `get_time` (Asia/Karachi). The screenshot is in `claude.png`.

## Reflection

I learned nothing new in this step. It was my first time making an MCP server, but I had already connected many plugins through MCP in Claude and Codex.

Nothing was hard: testing the greeting went smoothly.

Next I want to learn how to decide what goes into an MCP tool.
