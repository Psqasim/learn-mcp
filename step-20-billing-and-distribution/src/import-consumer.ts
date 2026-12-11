// The queue consumers: the same Worker that serves /mcp takes the messages
// bulk_import_orders sent and writes them to Neon, some time later.
//
// Delivery is at least once, so everything here is safe to run twice. Each
// message is acknowledged or retried on its own, so one failing message does
// not make the others run again.
//
// What is retried: anything that may work next time (the database or D1 is
// unreachable). What is not: a message we can't read, an import that isn't
// this user's, and a user who may no longer import. Retrying those would only
// fail again.
import { forTenant } from "./db";
import { importMessageSchema, IMPORT_SQL, importRows, type ImportMessage } from "./imports";
import { companyTier, resolveTenant } from "./tenant";
import { planAllowsBackgroundWork } from "./billing";
import { errorClass } from "./observe";

export const STOPPED_PLAN = "Stopped: the company's plan no longer includes bulk imports.";
export const STOPPED_NOT_ALLOWED =
  "Stopped: the person who started this import is no longer an admin of the company. Rows not yet imported were left out.";
export const GAVE_UP = "Could not be processed after several tries. Import this row again.";

async function importBatch(env: Env, message: ImportMessage): Promise<void> {
  const { orgId, userId, requestId, importId, rows } = message;
  // The role at the time of the call is not trusted: the person may have been
  // removed or demoted since. Looked up again right before writing.
  const now = await resolveTenant(env.DB, { sub: userId, org: orgId }, "org", requestId);
  const tier = now?.tier ?? (await companyTier(env.DB, orgId));

  const paid = await planAllowsBackgroundWork({ orgId, tier });

  await forTenant({ orgId, tier }, async (db) => {
    const found = (await db.query<{ stopped_reason: string | null }>(IMPORT_SQL.find, [orgId, importId, userId])).rows;
    if (found.length === 0) {
      console.error(`Import message refused: no such import for this company and user (request ${requestId})`);
      return;
    }
    if (found[0]!.stopped_reason) return;
    if (now?.role !== "admin") {
      await db.query(IMPORT_SQL.stop, [orgId, importId, STOPPED_NOT_ALLOWED]);
      return;
    }
    // Cancelled since the import was queued: stop here (step 20).
    if (!paid) {
      await db.query(IMPORT_SQL.stop, [orgId, importId, STOPPED_PLAN]);
      return;
    }
    await importRows(db, orgId, importId, rows, new Date().toISOString().slice(0, 10));
  });
}

// The dead-letter queue: a message that failed every retry. Its rows are
// recorded as failed, so the import still finishes instead of waiting forever.
// Rows already imported keep their record (ON CONFLICT DO NOTHING).
async function giveUp(env: Env, message: ImportMessage): Promise<void> {
  const { orgId, userId, importId, rows } = message;
  const tier = await companyTier(env.DB, orgId);
  await forTenant({ orgId, tier }, async (db) => {
    const found = (await db.query<{ stopped_reason: string | null }>(IMPORT_SQL.find, [orgId, importId, userId])).rows;
    // A stopped import stays as it was: its rows were left out on purpose.
    if (found.length === 0 || found[0]!.stopped_reason) return;
    const failed = rows.map((r) => ({ row_number: r.row, reason: GAVE_UP }));
    await db.query(IMPORT_SQL.failed, [orgId, importId, JSON.stringify(failed)]);
  });
}

export async function consumeImports(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const handle = batch.queue.endsWith("-dlq") ? giveUp : importBatch;
  for (const message of batch.messages) {
    const parsed = importMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      console.error(`Unreadable message ${message.id} on ${batch.queue}; dropped.`);
      message.ack();
      continue;
    }
    try {
      await handle(env, parsed.data);
      message.ack();
    } catch (error) {
      console.error(
        `Import batch failed (request ${parsed.data.requestId}):`,
        errorClass(error),
      );
      message.retry({ delaySeconds: Math.min(10 * message.attempts ** 2, 900) });
    }
  }
}
