import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { withDb } from "./db";
import type { Identity } from "./identity";
import {
  answerQuestion,
  compareDesigns,
  COMPARISON_NAMES,
  COMPARISONS,
  describeSchema,
  QUESTION_NAMES,
  QUESTIONS,
  type Row,
} from "./sales";

// One place for errors, so every failure tells the model what to do next.
function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

// The database is down or a query failed: log the reason for us, and give the
// model a message without any SQL or connection details.
//
// Postgres error classes 42 (a missing table or column), 3F (a missing schema)
// and 28 (a refused login) mean the server is set up wrong, and waiting won't
// fix that. Anything else (a dropped connection, a timeout) is worth a retry.
function databaseError(error: unknown) {
  console.error("Sales database error:", error instanceof Error ? error.message : error);
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^(42|3F|28)/.test(code)) {
    return toolError(
      "The sales database isn't set up correctly for this server (a table, schema or login is missing). " +
        "Retrying won't help: tell the user to contact the server's administrator.",
    );
  }
  return toolError("The sales database is temporarily unavailable. Wait a moment and try again.");
}

// All three sales tools only read, and the same call gives the same answer.
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

// One cell of a result row: money arrives as an exact decimal string.
const rowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));

// Rows as short text lines, for clients that read the text and not the structure.
function rowsAsText(rows: Row[]): string {
  if (rows.length === 0) return "No rows.";
  return rows
    .map((row) => "- " + Object.entries(row).map(([key, value]) => `${key}: ${value ?? "none"}`).join(", "))
    .join("\n");
}

// The factory: called once per request, never shared between requests.
//
// identity is the verified caller (user, company, role) from index.ts. No
// tool takes a user or company id as input: every query is scoped with the
// identity's company.
export function createServer(identity: Identity): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-05", version: "0.5.0" });

  server.registerTool(
    "list_company_members",
    {
      title: "List company members (admins only)",
      description:
        "List the people in your company with their role (admin or member). " +
        "Only company admins may call this; members get a permission error. " +
        "Emails are never returned.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            name: z.string(),
            role: z.string(),
            userRef: z.string().describe("The first 8 characters of the member's user id, to tell people apart."),
            joinedAt: z.string(),
          }),
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      // The role was looked up in D1 for this request (identity.ts), so a
      // demoted admin is refused on their very next call. This is a 403-style
      // refusal: the caller is known, but not allowed.
      if (identity.role !== "admin") {
        return toolError(
          "Permission denied (403): only company admins can list members. Your role is member, so ask an admin of your company.",
        );
      }

      let rows;
      try {
        const result = await env.DB.prepare(
          `SELECT u.name AS name, m.role AS role, m.userId AS userId, m.createdAt AS joinedAt
             FROM member m JOIN user u ON u.id = m.userId
            WHERE m.organizationId = ?
            ORDER BY m.createdAt`,
        )
          .bind(identity.orgId)
          .all<{ name: string; role: string; userId: string; joinedAt: string }>();
        rows = result.results;
      } catch {
        return toolError("The member list is temporarily unavailable. Wait a moment and try again.");
      }

      // Name, role and a short id only: no email leaves the server.
      const members = rows.map((r) => ({
        name: r.name,
        role: r.role,
        userRef: r.userId.slice(0, 8),
        joinedAt: String(r.joinedAt),
      }));
      const text =
        `${members.length} member(s) in your company:\n` +
        members.map((m) => `- ${m.name} (${m.role}, ${m.userRef})`).join("\n");
      return { content: [{ type: "text", text }], structuredContent: { members } };
    },
  );

  // ---- Sales tools (Neon). Every member of a company may read its sales. ----
  //
  // None of them takes SQL or a company id: the model picks a name from an
  // enum, the SQL is fixed in sales.ts, and the company is identity.orgId.

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe your company's sales database: its five tables (categories, products, customers, orders, " +
        "order_items), what each one holds, their columns, keys and constraints, and how many rows your company " +
        "has in each. Use it when the user asks what data is available or how the tables relate, or before " +
        "explaining a result of answer_business_question.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            purpose: z.string(),
            rowsForYourCompany: z.number(),
            columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
            constraints: z.array(z.object({ name: z.string(), definition: z.string() })),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      let tables;
      try {
        tables = await withDb((db) => describeSchema(db, identity.orgId));
      } catch (error) {
        return databaseError(error);
      }
      const text = tables
        .map(
          (t) =>
            `${t.name} (${t.rowsForYourCompany} rows for your company): ${t.purpose}\n` +
            `  columns: ${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")}\n` +
            `  keys: ${t.constraints.map((c) => c.definition).join("; ")}`,
        )
        .join("\n");
      return { content: [{ type: "text", text }], structuredContent: { tables } };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one common sales question from your company's own data. Pick the question that matches what " +
        "the user asked:\n" +
        QUESTION_NAMES.map((name) => `- ${name}: ${QUESTIONS[name].description}`).join("\n") +
        "\nMoney values are exact decimal strings in the company's currency. If none of these questions fits, " +
        "tell the user which questions you can answer instead of guessing.",
      inputSchema: z.object({
        question: z.enum(QUESTION_NAMES).describe("Which question to answer."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe("How many rows for the ranked questions (top_customers, top_products_*, largest_orders). Default 5."),
      }),
      outputSchema: z.object({
        question: z.string(),
        description: z.string(),
        rows: z.array(rowSchema),
      }),
      annotations: READ_ONLY,
    },
    async ({ question, limit }) => {
      let rows;
      try {
        rows = await withDb((db) => answerQuestion(db, identity.orgId, question, limit ?? 5));
      } catch (error) {
        return databaseError(error);
      }
      const { description } = QUESTIONS[question];
      const text =
        rows.length === 0
          ? `${description}\nYour company has no sales data for this yet.`
          : `${description}\n${rowsAsText(rows)}`;
      return { content: [{ type: "text", text }], structuredContent: { question, description, rows } };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the normalized tables",
      description:
        "Run the same question on your company's original flat spreadsheet (one row per order line, with the " +
        "customer and product details typed again on every row) and on the normalized tables, side by side, and " +
        "say what differs. Use it when the user asks why the data was split into tables, what normalization " +
        "fixed, or why the spreadsheet's numbers disagree. Comparisons:\n" +
        COMPARISON_NAMES.map((name) => `- ${name}: ${COMPARISONS[name].description}`).join("\n"),
      inputSchema: z.object({
        comparison: z.enum(COMPARISON_NAMES).describe("Which comparison to run."),
      }),
      outputSchema: z.object({
        comparison: z.string(),
        finding: z.string(),
        flatSheet: z.array(rowSchema),
        normalized: z.array(rowSchema),
      }),
      annotations: READ_ONLY,
    },
    async ({ comparison }) => {
      let result;
      try {
        result = await withDb((db) => compareDesigns(db, identity.orgId, comparison));
      } catch (error) {
        return databaseError(error);
      }
      const text =
        `${result.finding}\n\nFlat spreadsheet:\n${rowsAsText(result.flatSheet)}` +
        `\n\nNormalized tables:\n${rowsAsText(result.normalized)}`;
      return { content: [{ type: "text", text }], structuredContent: { comparison, ...result } };
    },
  );

  return server;
}
