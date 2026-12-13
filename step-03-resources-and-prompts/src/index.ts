import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerNoteResources, registerNotesPrompt } from "./note-context";
import { registerNoteTools } from "./notes";

function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });
  registerNoteTools(server, env.NOTES, () => handleMcp.notify.resourcesChanged());
  registerNoteResources(server, env.NOTES);
  registerNotesPrompt(server);
  return server;
}

// The handler can be reused while each request gets its own server instance.
const handleMcp = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handleMcp(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
