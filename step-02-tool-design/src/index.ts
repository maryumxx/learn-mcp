import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerNoteTools } from "./notes";

function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });
  registerNoteTools(server, env.NOTES);
  return server;
}

// The handler can be reused while each request gets its own server instance.
const handleMcp = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handleMcp(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
