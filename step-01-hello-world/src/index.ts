import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const greetInput = z.strictObject({
  name: z.string().max(80).trim().min(1).describe("The name of the person to greet."),
});
const greetOutput = z.object({ greeting: z.string() });

const timeInput = z.strictObject({
  timezone: z.string().trim().min(1).max(64).regex(/^[A-Za-z]/).optional()
    .describe("An IANA time zone such as Asia/Karachi. Omit to use UTC."),
});
const timeOutput = z.object({
  timezone: z.string(),
  localTime: z.string(),
  utcTime: z.iso.datetime(),
});

function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      description: "Return a friendly Stockroom greeting for a person by name.",
      inputSchema: greetInput,
      outputSchema: greetOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      description: "Return the current time in a requested time zone, and the same instant in UTC.",
      inputSchema: timeInput,
      outputSchema: timeOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    ({ timezone = "UTC" }) => {
      let formatter: Intl.DateTimeFormat;
      try {
        formatter = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "medium",
          timeStyle: "long",
        });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return {
          isError: true,
          content: [{ type: "text", text: "Use a valid IANA time zone like Asia/Karachi or omit the time zone for UTC." }],
        };
      }

      const now = new Date();
      const localTime = formatter.format(now);
      return {
        content: [{ type: "text", text: `${localTime} (${timezone})` }],
        structuredContent: { timezone, localTime, utcTime: now.toISOString() },
      };
    },
  );

  return server;
}

// The handler can be reused while each request gets its own server instance.
const handleMcp = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handleMcp(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
