// The import tools: start an import (it answers at once) and ask how it went.
import { inSpan } from "./observe";
import { confirmAction, confirmationToken, SERVER_CONFIRMS } from "./confirm";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { rateLimit } from "./draft-tools";
import {
  CSV_HEADER,
  GIVE_UP_AFTER_MS,
  IMPORT_SQL,
  MAX_CSV_CHARS,
  MAX_IMPORT_ROWS,
  ROWS_PER_MESSAGE,
  splitCsv,
  type ImportMessage,
} from "./imports";
import { tenantEnvelope, type TenantContext } from "./tenant";

// Enough to act on, small enough for the model's context.
const FAILURES_SHOWN = 20;

function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

const UNAVAILABLE = "The sales database is temporarily unavailable. Wait a moment and try again.";

export function registerImportTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import past orders from CSV (admins only)",
      description:
        `Import many past orders from CSV text. The first line must be "${CSV_HEADER}", optionally followed by ` +
        `",unit_price" (empty means today's list price). Each row becomes one order with one product: a date ` +
        "(YYYY-MM-DD), the customer's exact name or email, the product's exact name and a quantity. Up to " +
        `${MAX_IMPORT_ROWS} rows. It returns an import ID at once and imports in the background; call ` +
        "get_import_status with that ID to see the result. Calling it twice with the same file imports the orders " +
        "twice, so never repeat it to check progress. Only company admins may call it. " +
        SERVER_CONFIRMS,
      inputSchema: z
        .object({
          csv: z.string().min(1).max(MAX_CSV_CHARS).describe("The CSV text, including the header line."),
          confirmationToken,
        })
        .strict(),
      outputSchema: z.object({ importId: z.string(), totalRows: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ csv, confirmationToken: token }, ctx) => {
      const limited = await rateLimit(tenant);
      if (limited) return limited;
      if (tenant.role !== "admin") {
        return toolError(
          "Permission denied (403): only company admins can import orders. Your role is member, so ask an admin of your company.",
        );
      }
      const split = splitCsv(csv);
      if (!split.ok) return toolError(`${split.reason} Nothing was imported.`);
      const { rows } = split;

      const ask = await confirmAction(tenant, ctx, {
        tool: "bulk_import_orders",
        args: { csv },
        summary: `This records ${rows.length} order(s) from the file. There is no tool to delete them afterwards.`,
        word: "IMPORT",
        token,
      });
      if (ask) return ask;

      const importId = crypto.randomUUID();
      try {
        await forTenant(tenant, (db) =>
          db.query(IMPORT_SQL.insert, [tenant.orgId, importId, tenant.userId, rows.length]),
        );
      } catch (error) {
        console.error("Sales database error:", error instanceof Error ? error.message : error);
        return toolError(`${UNAVAILABLE} Nothing was imported.`);
      }

      try {
        const messages: { body: ImportMessage }[] = [];
        for (let i = 0; i < rows.length; i += ROWS_PER_MESSAGE) {
          messages.push({
            body: { ...tenantEnvelope(tenant), importId, rows: rows.slice(i, i + ROWS_PER_MESSAGE) },
          });
        }
        // One call for the whole file, not one per message.
        await inSpan("queue.send imports", { messages: messages.length }, () => env.ORDER_IMPORTS.sendBatch(messages));
      } catch (error) {
        console.error("Queue send failed:", error instanceof Error ? error.message : error);
        // Stop it, so anything that did reach the queue is not imported later.
        // If this fails too, get_import_status reports it incomplete in time.
        const reason = "Stopped: the file could not be queued.";
        await forTenant(tenant, (db) => db.query(IMPORT_SQL.stop, [tenant.orgId, importId, reason])).catch(() => {});
        return toolError(
          `The import could not be started. Wait a moment, then check import ${importId} with get_import_status ` +
            "before sending the file again.",
        );
      }

      const text =
        `Import ${importId} started: ${rows.length} rows are being imported in the background. ` +
        "Call get_import_status with this import ID to see how it went.";
      return { content: [{ type: "text", text }], structuredContent: { importId, totalRows: rows.length } };
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Import status",
      description:
        "How one of your own CSV imports is going: rows imported, rows failed with the reason for each (the first " +
        `${FAILURES_SHOWN}), and whether it has finished. Without an import ID it reports your latest import. If it ` +
        "is still running, wait a little before asking again.",
      inputSchema: z.object({ importId: z.uuid().optional().describe("The ID bulk_import_orders returned.") }).strict(),
      outputSchema: z.object({
        importId: z.string(),
        state: z.enum(["queued", "running", "finished", "stopped", "incomplete"]),
        totalRows: z.number(),
        imported: z.number(),
        failed: z.number(),
        stoppedReason: z.string().nullable(),
        failures: z.array(z.object({ row: z.number(), reason: z.string() })),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ importId }) => {
      let found;
      try {
        found = await forTenant(tenant, async (db) => {
          const status = (await db.query(IMPORT_SQL.status, [tenant.orgId, tenant.userId, importId ?? null])).rows[0];
          if (!status) return null;
          const failures = (
            await db.query<{ row: number; reason: string }>(IMPORT_SQL.failures, [
              tenant.orgId,
              status.import_id,
              FAILURES_SHOWN,
            ])
          ).rows;
          return { status, failures };
        });
      } catch (error) {
        console.error("Sales database error:", error instanceof Error ? error.message : error);
        return toolError(UNAVAILABLE);
      }
      // The same words for an unknown ID and for someone else's import.
      if (!found) return toolError("No such import of yours. Check the ID, or start one with bulk_import_orders.");

      const { status, failures } = found;
      const handled = status.done + status.failed;
      const state = status.stopped_reason
        ? ("stopped" as const)
        : handled >= status.total_rows
          ? ("finished" as const)
          : Date.now() - new Date(status.created_at).getTime() > GIVE_UP_AFTER_MS
            ? ("incomplete" as const)
            : handled > 0
              ? ("running" as const)
              : ("queued" as const);
      const result = {
        importId: status.import_id as string,
        state,
        totalRows: status.total_rows as number,
        imported: status.done as number,
        failed: status.failed as number,
        stoppedReason: status.stopped_reason as string | null,
        failures,
      };
      const text =
        `Import ${result.importId} is ${state}: ${result.imported} of ${result.totalRows} rows imported, ` +
        `${result.failed} failed.` +
        (result.stoppedReason ? ` ${result.stoppedReason}` : "") +
        (state === "incomplete"
          ? ` ${result.totalRows - handled} rows were never processed and will not be. Check list_orders, then import only the missing rows.`
          : "") +
        (failures.length > 0 ? `\n${failures.map((f) => `- row ${f.row}: ${f.reason}`).join("\n")}` : "") +
        (result.failed > failures.length ? `\n…and ${result.failed - failures.length} more failed rows.` : "");
      return { content: [{ type: "text", text }], structuredContent: result };
    },
  );
}
