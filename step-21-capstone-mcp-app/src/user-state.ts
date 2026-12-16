// One Durable Object per user per company: the user's write-rate counter and the
// confirmations they have already used. The Worker stays stateless; what must
// survive between requests and stay correct when two requests arrive at once
// lives here.
//
// Why this is safe under simultaneous calls: one object runs one piece of code
// at a time, and its SQLite storage is synchronous. A method that reads, then
// writes, with no `await` in between, cannot be interrupted.
//
// The object is named with tenantObjectName() (src/tenant.ts), from the
// verified company and user ids. Nothing here takes an id from a tool.
import { DurableObject } from "cloudflare:workers";

export const WRITES_PER_MINUTE = 20;
const WINDOW_MS = 60 * 1000;

export type RateResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS used_confirmations (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS writes (at INTEGER NOT NULL)");
  }

  // Count one write, or refuse it. A sliding window: at any moment, at most
  // WRITES_PER_MINUTE allowed writes in the last 60 seconds. Refused calls are
  // not counted, so waiting the stated time always works.
  takeWrite(now: number = Date.now()): RateResult {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM writes WHERE at <= ?", now - WINDOW_MS);
    const { used, oldest } = sql
      .exec<{ used: number; oldest: number | null }>("SELECT count(*) AS used, min(at) AS oldest FROM writes")
      .one();
    if (used >= WRITES_PER_MINUTE) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest! + WINDOW_MS - now) / 1000)) };
    }
    sql.exec("INSERT INTO writes (at) VALUES (?)", now);
    return { allowed: true };
  }

  // A confirmation works once: true the first time its id is seen.
  useConfirmation(id: string, ttlMs: number): boolean {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM used_confirmations WHERE expires_at <= ?", Date.now());
    if (sql.exec("SELECT 1 FROM used_confirmations WHERE id = ?", id).toArray().length > 0) return false;
    sql.exec("INSERT INTO used_confirmations (id, expires_at) VALUES (?, ?)", id, Date.now() + ttlMs);
    return true;
  }
}
