import { exports } from "cloudflare:workers";
import { expect, it } from "vitest";

const protocolVersion = "2026-07-28";

function sendMcpRequest(
  id: number,
  method: "tools/list" | "tools/call",
  tool?: { name: string; arguments: Record<string, unknown> },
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

type NoteSummary = { id: string; title: string; createdAt: string };
type NoteResult = { note: NoteSummary & { body: string } };
type NotePage = { notes: NoteSummary[]; nextCursor: string | null };

async function callTool<Data = unknown>(name: string, args: Record<string, unknown>) {
  const response = await sendMcpRequest(1, "tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  expect(response.headers.has("Mcp-Session-Id")).toBe(false);
  const reply = await response.json<{
    id: number;
    error?: unknown;
    result: { isError?: boolean; content: { text: string }[]; structuredContent: Data };
  }>();
  expect(reply.id).toBe(1);
  expect(reply.error).toBeUndefined();
  return reply.result;
}

it("advertises the four notes tools with the expected annotations", async () => {
  const response = await sendMcpRequest(1, "tools/list");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    id: 1,
    result: { tools: [
      { name: "list_notes", annotations: { readOnlyHint: true, destructiveHint: false } },
      { name: "get_note", annotations: { readOnlyHint: true, destructiveHint: false } },
      { name: "create_note", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false } },
      { name: "delete_note", annotations: { readOnlyHint: false, destructiveHint: true } },
    ] },
  });
});

it("stores and pages separate notes across MCP requests", async () => {
  const [karachi, lahore] = await Promise.all([
    callTool<NoteResult>("create_note", { title: "Karachi Foods", body: "Send a price list on Friday." }),
    callTool<NoteResult>("create_note", { title: "Lahore Traders", body: "Follow up about their order." }),
  ]);
  const karachiNote = karachi.structuredContent.note;
  const lahoreNote = lahore.structuredContent.note;
  expect(karachiNote.id).not.toBe(lahoreNote.id);
  expect(JSON.parse(karachi.content[1].text)).toEqual(karachi.structuredContent);

  const firstPage = (await callTool<NotePage>("list_notes", { limit: 1 })).structuredContent;
  expect(firstPage.notes).toHaveLength(1);
  expect(firstPage.nextCursor).toBeTypeOf("string");
  const secondPage = (await callTool<NotePage>("list_notes", {
    limit: 1,
    cursor: firstPage.nextCursor,
  })).structuredContent;
  expect(secondPage.notes).toHaveLength(1);
  const summaries = [...firstPage.notes, ...secondPage.notes];
  expect(summaries.map(note => note.id).sort()).toEqual([karachiNote.id, lahoreNote.id].sort());
  for (const summary of summaries) expect(summary).not.toHaveProperty("body");

  const saved = await callTool<NoteResult>("get_note", { id: karachiNote.id });
  expect(saved.structuredContent.note).toEqual(karachiNote);
});

it("requires confirmation to delete a note and reports a missing note afterward", async () => {
  const created = await callTool<NoteResult>("create_note", { title: "Draft", body: "Remove after review." });
  const { id } = created.structuredContent.note;

  const unconfirmed = await callTool("delete_note", { id });
  expect(unconfirmed).toMatchObject({
    isError: true,
    content: [{ type: "text", text: expect.stringContaining("confirm permanent deletion") }],
  });
  expect((await callTool<NoteResult>("get_note", { id })).structuredContent.note.id).toBe(id);

  const deleted = await callTool("delete_note", { id, confirmed: true });
  expect(deleted.structuredContent).toEqual({ id, deleted: true });
  const missing = await callTool("get_note", { id });
  expect(missing).toMatchObject({
    isError: true,
    content: [{ type: "text", text: expect.stringContaining("Call list_notes") }],
  });
});

it("rejects invalid inputs before writing a note", async () => {
  const response = await callTool("create_note", { title: "   ", body: "This should not be saved." });
  expect(response).toMatchObject({
    isError: true,
    content: [{ type: "text", text: expect.stringContaining("title") }],
  });
});
