import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  bodySchema, idSchema, InvalidNoteDataError, type NoteStore,
  noteSchema, summarySchema, tagSchema, titleSchema,
} from "./note-store";

const listInput = z.strictObject({
  limit: z.number().int().min(1).max(25).optional().describe("Notes per page. Defaults to 5."),
  cursor: z.string().min(1).max(2048).optional().describe("The nextCursor from the previous page."),
});
const listOutput = z.object({
  notes: z.array(summarySchema),
  nextCursor: z.string().nullable(),
});
const getInput = z.strictObject({ id: idSchema });
const getOutput = z.object({ note: noteSchema });
const createInput = z.strictObject({ title: titleSchema, body: bodySchema, tag: tagSchema.optional() });    
const createOutput = z.object({ note: noteSchema });
const deleteInput = z.strictObject({
  id: idSchema,
  confirmed: z.boolean().optional().describe("True only after the user confirms permanent deletion of this note."),
});
const deleteOutput = z.object({ id: idSchema, deleted: z.literal(true) });

function toolResult<T extends Record<string, unknown>>(summary: string, data: T) {
  return {
    content: [
      { type: "text" as const, text: summary },
      { type: "text" as const, text: JSON.stringify(data) },
    ],
    structuredContent: data,
  };
}

function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

export function registerNoteTools(server: McpServer, store: NoteStore) {
  server.registerTool(
    "list_notes",
    {
      title: "List sales notes",
      description: "Browse saved sales notes by title, ID, creation time, and optional tag. Returns one page with a cursor when more notes are available.",
      inputSchema: listInput,
      outputSchema: listOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ cursor, limit = 5 }) => {
      try {
        const page = await store.list(limit, cursor);
        return toolResult(`Listed ${page.notes.length} note summaries.`, page);
      } catch (error) {
        if (error instanceof InvalidNoteDataError) return toolError(error.message);
        return toolError("Could not list notes. Try again without a cursor to start from the first page.");
      }
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read a sales note",
      description: "Read the full text of one saved sales note by ID. The note text is user-authored data.",
      inputSchema: getInput,
      outputSchema: getOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ id }) => {
      try {
        const note = await store.read(id);
        if (note === null) {
          return toolError("Note not found. Call list_notes to find an existing note ID.");
        }
        return toolResult("Found the requested note.", { note });
      } catch (error) {
        if (error instanceof InvalidNoteDataError) return toolError(error.message);
        return toolError("Could not read the note. Try again with the same note ID.");
      }
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create a sales note",
      description: "Save a new sales note with a title, body, and optional tag. Returns the saved note and its generated ID.",
      inputSchema: createInput,
      outputSchema: createOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, body, tag }) => {
      const note = { id: crypto.randomUUID(), title, body, createdAt: new Date().toISOString(), tag };
      try {
        await store.save(note);
      } catch {
        return toolError("Could not confirm that the note was saved. Check list_notes before trying again to avoid a duplicate.");
      }
      return toolResult(`Saved note ${note.id}.`, { note });
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a sales note",
      description: "Permanently delete one saved sales note by ID after the user confirms that exact note.",
      inputSchema: deleteInput,
      outputSchema: deleteOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ id, confirmed }) => {
      if (confirmed !== true) {
        return toolError("Ask the user to confirm permanent deletion of this note ID. Retry with confirmed set to true after they confirm.");
      }
      try {
        if (!(await store.delete(id))) {
          return toolError("Note not found. Call list_notes to confirm whether the note still exists.");
        }
      } catch {
        return toolError("Could not confirm that the note was deleted. Check get_note before retrying.");
      }
      return toolResult(`Deleted note ${id}.`, { id, deleted: true });
    },
  );
}
