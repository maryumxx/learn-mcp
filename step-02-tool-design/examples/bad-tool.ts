import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// This comparison example is outside the Worker entry point and performs no writes.
export function registerBadTool(server: McpServer) {
  server.registerTool("do", { inputSchema: z.object({ data: z.unknown().optional() }) }, () => ({
    content: [{ type: "text", text: "Done." }],
  }));
}
