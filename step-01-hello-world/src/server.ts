import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Used when get_time is called without a timezone. UTC is neutral for
// Stockroom's customers, who are spread across many countries.
const DEFAULT_TIMEZONE = "UTC";

// The factory: called once per request, never shared between requests.
// Anything that must outlive a request belongs in a store (KV, D1, Neon),
// never in a variable at module level.
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      // Descriptions are prompts for the model: say what it does and when to use it.
      description:
        "Return a short, friendly greeting for one person. Use this when the user asks you to greet or say hello to someone by name.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet, for example \"Ayesha\"."),
      }),
      outputSchema: z.object({
        greeting: z.string().describe("The greeting text."),
      }),
      // Read-only and self-contained: it changes nothing and calls no outside service.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}!`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time, in a given IANA timezone such as \"Asia/Karachi\" or \"Europe/London\". If no timezone is given, use UTC. Use this when the user asks what time it is somewhere.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("An IANA timezone name, for example \"Asia/Karachi\". Leave out for UTC."),
      }),
      outputSchema: z.object({
        timezone: z.string().describe("The timezone used."),
        local: z.string().describe("The current date and time in that timezone, readable by a person."),
        iso: z.string().describe("The same moment as an ISO 8601 timestamp in UTC."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? DEFAULT_TIMEZONE;
      const now = new Date();

      let local: string;
      try {
        // Intl throws a RangeError for a timezone it doesn't know,
        // which is how we check the name against the real IANA list.
        local = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // A clear, recoverable error the model can act on, not a crash.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${zone}" is not a known IANA timezone. Try a name like "Asia/Karachi", "Europe/London" or "UTC".`,
            },
          ],
        };
      }

      return {
        content: [{ type: "text", text: `It is ${local} (${zone}).` }],
        structuredContent: { timezone: zone, local, iso: now.toISOString() },
      };
    },
  );

  return server;
}
