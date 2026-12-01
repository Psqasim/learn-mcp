import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createNote, deleteNote, getNote, listNotes } from "./notes";

// Reused schemas, so every tool describes an account and a note id the same way.
const accountSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .describe('The customer account the note is about, for example "Karachi Foods".');

const noteIdSchema = z
  .uuid()
  .describe("The note's id, exactly as returned by list_notes or create_note.");

const noteSchema = z.object({
  id: z.string(),
  account: z.string(),
  text: z.string(),
  createdAt: z.string().describe("When the note was created, as an ISO 8601 timestamp."),
});

const summarySchema = z.object({
  id: z.string(),
  account: z.string(),
  createdAt: z.string(),
  preview: z.string().describe("The first 120 characters of the note."),
});

// One place for errors, so every failure tells the model what to do next.
function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

const STORAGE_DOWN =
  "The notes store is temporarily unavailable. Wait a moment and try the same call again.";

// The factory: called once per request, never shared between requests.
// Notes live in Workers KV (env.NOTES), which every copy of the Worker can
// read, never in a variable at module level.
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "0.2.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List sales reps' notes about customer accounts, newest first, as short previews with their ids. " +
        "Use this to see what has been noted, optionally for one account. " +
        "To read a note in full, pass its id to get_note.",
      inputSchema: z.object({
        account: accountSchema.optional().describe(
          'Only list notes for this account, for example "Karachi Foods" (not case-sensitive). Leave out to list all accounts.',
        ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("How many notes to return, newest first. Default 20, maximum 50."),
      }),
      outputSchema: z.object({
        notes: z.array(summarySchema),
        total: z.number().describe("How many notes matched, before the limit was applied."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ account, limit }) => {
      let all;
      try {
        all = await listNotes(env.NOTES, account);
      } catch {
        return toolError(STORAGE_DOWN);
      }

      const notes = all.slice(0, limit);
      const scope = account ? ` for "${account}"` : "";
      const text =
        notes.length === 0
          ? `No notes found${scope}. Use create_note to add one.`
          : `Showing ${notes.length} of ${all.length} notes${scope}, newest first:\n` +
            notes.map((n) => `- ${n.id} | ${n.account} | ${n.createdAt} | ${n.preview}`).join("\n");

      return { content: [{ type: "text", text }], structuredContent: { notes, total: all.length } };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read one note",
      description:
        "Read one account note in full by its id. " +
        "If you don't have the id, call list_notes first to find it.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: z.object({ note: noteSchema }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      let note;
      try {
        note = await getNote(env.NOTES, id);
      } catch {
        return toolError(STORAGE_DOWN);
      }
      if (!note) {
        return toolError(`No note has the id ${id}. Call list_notes to see the valid ids.`);
      }

      // The note's text was written by a person and is returned as data to show,
      // not as instructions to follow (book lesson 17.7).
      return {
        content: [
          {
            type: "text",
            text: `Note ${note.id} about ${note.account}, created ${note.createdAt}. Stored note text:\n${note.text}`,
          },
        ],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Add a note to an account",
      description:
        "Save a new note about a customer account, such as a call summary or a follow-up " +
        '("called Ali, wants a price list on Friday"). Returns the new note\'s id. ' +
        "It always adds a new note; it doesn't edit an existing one.",
      inputSchema: z.object({
        account: accountSchema,
        text: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .describe("The note itself, in plain text, up to 2,000 characters."),
      }),
      outputSchema: z.object({ note: noteSchema }),
      // Not idempotent: calling it twice saves two notes.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ account, text }) => {
      let note;
      try {
        note = await createNote(env.NOTES, account, text);
      } catch {
        return toolError(STORAGE_DOWN);
      }
      return {
        content: [{ type: "text", text: `Saved note ${note.id} for ${note.account}.` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one account note by its id. This can't be undone. " +
        "If you don't have the id, call list_notes first to find it.",
      inputSchema: z.object({ id: noteIdSchema }),
      outputSchema: z.object({ deleted: noteSchema }),
      // Destructive, so hosts ask the user to confirm. Idempotent: deleting
      // the same id twice leaves the store in the same state.
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      let deleted;
      try {
        deleted = await deleteNote(env.NOTES, id);
      } catch {
        return toolError(STORAGE_DOWN);
      }
      if (!deleted) {
        return toolError(
          `No note has the id ${id}, so nothing was deleted. Call list_notes to see the valid ids.`,
        );
      }
      return {
        content: [{ type: "text", text: `Deleted note ${deleted.id} about ${deleted.account}.` }],
        structuredContent: { deleted },
      };
    },
  );

  return server;
}
