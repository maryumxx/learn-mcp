import { env, exports } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";

const protocolVersion = "2026-07-28";

beforeEach(async () => {
  const { keys } = await env.NOTES.list({ prefix: "note:" });
  await Promise.all(keys.map(({ name }) => env.NOTES.delete(name)));
});

function sendMcpRequest(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
) {
  const headers = new Headers({
    // The in-process fetch lacks the Host header an HTTP client sends.
    Host: "localhost",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": protocolVersion,
    "Mcp-Method": method,
  });
  if (name) headers.set("Mcp-Name", name);

  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": protocolVersion,
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-tests", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

type NoteSummary = { id: string; title: string; createdAt: string; tag?: string };
type NoteResult = { note: NoteSummary & { body: string } };
type NotePage = { notes: NoteSummary[]; nextCursor: string | null };

async function callTool<Data = unknown>(name: string, args: Record<string, unknown>) {
  const response = await sendMcpRequest(1, "tools/call", { name, arguments: args }, name);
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

it("advertises the note template and reads the same tagged note as a tool and resource", async () => {
  const templates = await sendMcpRequest(1, "resources/templates/list");
  expect(await templates.json()).toMatchObject({
    result: { resourceTemplates: [{ uriTemplate: "note://{id}", mimeType: "text/plain" }] },
  });

  const created = await callTool<NoteResult>("create_note", {
    title: "Karachi Foods", body: "Send a price list on Friday.", tag: "follow-up",
  });
  const note = created.structuredContent.note;
  expect(note.tag).toBe("follow-up");
  const uri = `note://${note.id}`;

  const list = await sendMcpRequest(1, "resources/list");
  expect(await list.json()).toMatchObject({
    result: { resources: [{ uri, title: note.title, mimeType: "text/plain" }] },
  });
  const page = await callTool<NotePage>("list_notes", {});
  expect(page.structuredContent.notes).toMatchObject([{ id: note.id, tag: "follow-up" }]);

  const read = await sendMcpRequest(1, "resources/read", { uri }, uri);
  expect(await read.json()).toMatchObject({
    result: { contents: [{ uri, mimeType: "text/plain", text: note.body }] },
  });

  const deleted = await callTool("delete_note", { id: note.id, confirmed: true });
  expect(deleted.structuredContent).toEqual({ id: note.id, deleted: true });
  const afterDelete = await sendMcpRequest(1, "resources/list");
  expect(await afterDelete.json()).toMatchObject({ result: { resources: [] } });
  const missing = await sendMcpRequest(1, "resources/read", { uri }, uri);
  expect(await missing.json()).toMatchObject({ error: { code: -32602, data: { uri } } });
});

it("paginates resource URIs and can read notes saved without a tag", async () => {
  const summaries = Array.from({ length: 26 }, (_, index) => ({
    id: crypto.randomUUID(), title: `Note ${index}`, createdAt: new Date().toISOString(),
  }));
  await Promise.all(summaries.map(summary => env.NOTES.put(
    `note:${summary.id}`, JSON.stringify({ ...summary, body: "Saved before tags." }), { metadata: summary },
  )));

  type ResourcePage = { result: { resources: { uri: string }[]; nextCursor?: string } };
  const list = await sendMcpRequest(1, "resources/list");
  const { resources, nextCursor } = (await list.json<ResourcePage>()).result;
  expect(resources).toHaveLength(25);
  expect(nextCursor).toBeTypeOf("string");
  const next = await sendMcpRequest(1, "resources/list", { cursor: nextCursor });
  const finalPage = (await next.json<ResourcePage>()).result;
  expect(finalPage.resources).toHaveLength(1);
  expect(finalPage.nextCursor).toBeUndefined();
  expect([...resources, ...finalPage.resources].map(resource => resource.uri).sort())
    .toEqual(summaries.map(summary => `note://${summary.id}`).sort());

  const uri = finalPage.resources[0].uri;
  const read = await sendMcpRequest(1, "resources/read", { uri }, uri);
  expect(await read.json()).toMatchObject({ result: { contents: [{ text: "Saved before tags." }] } });
});

it("offers a weekly prompt with optional tag filtering", async () => {
  const name = "summarize_notes";
  const list = await sendMcpRequest(1, "prompts/list");
  expect(await list.json()).toMatchObject({
    result: { prompts: [{ name, arguments: [{ name: "tag", required: false }] }] },
  });

  type PromptResponse = { result: { messages: { role: string; content: { text: string } }[] } };
  const tagged = await sendMcpRequest(1, "prompts/get", { name, arguments: { tag: "follow-up" } }, name);
  const [message] = (await tagged.json<PromptResponse>()).result.messages;
  expect(message.role).toBe("user");
  for (const instruction of ["past seven days", "`follow-up`", "list_notes", "get_note", "note://"]) {
    expect(message.content.text).toContain(instruction);
  }

  const untagged = await sendMcpRequest(1, "prompts/get", { name }, name);
  expect((await untagged.json<PromptResponse>()).result.messages[0].content.text).toContain("Include all tags.");

  const invalid = await sendMcpRequest(1, "prompts/get", { name, arguments: { tag: "two words" } }, name);
  expect(await invalid.json()).toMatchObject({ error: { code: -32602 } });
});
