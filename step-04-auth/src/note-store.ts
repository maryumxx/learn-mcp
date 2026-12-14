import { z } from "zod";

export const idSchema = z.uuid().describe("The note ID returned by list_notes or create_note.");
export const titleSchema = z.string().max(100).trim().min(1).describe("A short title that identifies the sales note.");
export const bodySchema = z.string().max(2000).trim().min(1).describe("The text of the sales note.");
export const tagSchema = z.string().max(40).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .describe("A lowercase tag such as follow-up, using letters, digits, and hyphens.");

export const summarySchema = z.object({
  id: idSchema,
  title: titleSchema,
  createdAt: z.iso.datetime(),
  tag: tagSchema.optional(),
});
export const noteSchema = summarySchema.extend({ body: bodySchema });

export class InvalidNoteDataError extends Error {}

export class NoteStore {
  private readonly prefix: string;

  constructor(private readonly kv: KVNamespace, owner: { orgId: string; userId: string }) {
    this.prefix = `org:${encodeURIComponent(owner.orgId)}:user:${encodeURIComponent(owner.userId)}:note:`;
  }

  async list(limit: number, cursor?: string) {
    const page = await this.kv.list({ prefix: this.prefix, limit, cursor });
    const notes = page.keys.map(({ metadata }) => {
      const summary = summarySchema.safeParse(metadata);
      if (!summary.success) {
        throw new InvalidNoteDataError("A saved note has invalid list metadata. Ask the Worker owner to check the notes store.");
      }
      return summary.data;
    });
    return { notes, nextCursor: page.list_complete ? null : page.cursor };
  }

  async read(id: string) {
    const record = await this.kv.get(`${this.prefix}${id}`, "json");
    if (record === null) return null;

    const note = noteSchema.safeParse(record);
    if (!note.success) {
      throw new InvalidNoteDataError("The saved note has an invalid format. Ask the Worker owner to check the notes store.");
    }
    return note.data;
  }

  async save(note: z.infer<typeof noteSchema>) {
    const { body, ...summary } = note;
    // Listing summaries does not require a separate KV read for each note.
    await this.kv.put(`${this.prefix}${note.id}`, JSON.stringify({ ...summary, body }), { metadata: summary });
  }

  async delete(id: string) {
    const key = `${this.prefix}${id}`;
    if (await this.kv.get(key) === null) return false;
    await this.kv.delete(key);
    return true;
  }
}
