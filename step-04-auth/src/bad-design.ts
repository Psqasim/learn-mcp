// A deliberately BAD version of create_note, kept only for the tool-design
// comparison in NOTES.md and its test. It is never registered on the live
// server (src/index.ts uses createServer() from server.ts), so real clients
// can't see it. Don't copy this pattern.

import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";

export function createBadServer(): McpServer {
  const server = new McpServer({ name: "bad-design-demo", version: "0.0.1" });

  server.registerTool(
    // Bad: a vague name. "save" what? The model can't tell it apart from
    // any other tool that saves something.
    "save",
    {
      // Bad: no title, no description, so the model must guess when to use it.
      // Bad: a loose schema. `data` can be anything, so nothing is checked.
      inputSchema: z.object({ data: z.any() }),
      // Bad: no annotations, so the host must assume the worst about it.
    },
    async ({ data }) => {
      // Bad: throws an opaque error instead of saying what to fix.
      if (!data) throw new Error("bad input");

      // Bad: a timestamp key can collide when two calls land in the same
      // millisecond, and with no metadata the note never shows in list_notes.
      await env.NOTES.put(`note:${Date.now()}`, JSON.stringify(data));

      // Bad: returns "ok" with no id, so the model can't read or delete
      // what it just saved.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );

  return server;
}
