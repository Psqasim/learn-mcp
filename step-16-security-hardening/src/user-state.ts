// One Durable Object per user per company: the order draft being built over
// several messages, and the user's write-rate counter. The Worker stays
// stateless; what must survive between requests, and must stay correct when
// two requests arrive at once, lives here.
//
// Why this is safe under simultaneous calls: one object runs one piece of code
// at a time, and its SQLite storage is synchronous. A method that reads, then
// writes, with no `await` in between, cannot be interrupted.
//
// The object is addressed with tenantObjectName() (src/tenant.ts), built from
// the verified company and user ids. Nothing here takes an id from a tool.
import { DurableObject } from "cloudflare:workers";

export const WRITES_PER_MINUTE = 20;
export const MAX_DRAFT_ITEMS = 20;
export const MAX_QUANTITY = 10_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
const WINDOW_MS = 60 * 1000;
// If a submit never reports back (the Worker died), then after this long the
// draft may be submitted again or cleared. It stays closed to additions.
const SUBMIT_LOCK_MS = 60 * 1000;

export interface DraftItem {
  product: string;
  quantity: number;
}

export interface Draft {
  customer: string | null;
  items: DraftItem[];
  updatedAt: string | null; // null: there is no draft
}

export type DraftResult = { ok: true; draft: Draft } | { ok: false; reason: string };

export type RateResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export type SubmitStart =
  | { ok: true; draft: Draft; orderNumber: string; orderDate: string }
  | { ok: false; reason: string };

// The whole draft is one row: it is small and always read and written together.
interface StoredDraft {
  customer: string | null;
  items: DraftItem[];
  updatedAt: number;
  // Fixed at the first submit and kept until the draft is gone. If the order
  // was saved but the answer never arrived, a second submit uses the same
  // number, and the database's UNIQUE key refuses a duplicate order.
  order: { number: string; date: string } | null;
  // 0 unless a submit has started and not yet reported back.
  submittingUntil: number;
}

const BEING_SUBMITTED = "The draft is being submitted right now. Wait a moment, then call view_draft.";
const UNFINISHED =
  "An earlier submit of this draft never finished. Call submit_draft again (it cannot record the order twice) " +
  "or clear_draft.";

function view(draft: StoredDraft | null): Draft {
  return draft
    ? { customer: draft.customer, items: draft.items, updatedAt: new Date(draft.updatedAt).toISOString() }
    : { customer: null, items: [], updatedAt: null };
}

// One webhook subscription (step 15), kept in its owner's object. The secret
// is the client's: it signs deliveries and is never returned or logged.
export interface Subscription {
  id: string;
  name: string;
  url: string;
  secret: string;
  expiresAt: number;
}

export const MAX_SUBSCRIPTIONS = 5;
// A send in progress holds its event this long (a send times out after 5s).
const SEND_LEASE_MS = 30_000;
export type Claim = { status: "send"; messageId: string } | { status: "done" } | { status: "busy" };
// How long a delivered event is remembered, to skip a redelivered message.
const REMEMBER_MS = 7 * 24 * 60 * 60 * 1000;

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS subscriptions (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, " +
        "secret TEXT NOT NULL, expires_at INTEGER NOT NULL)",
    );
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS deliveries (sub_id TEXT NOT NULL, event_id TEXT NOT NULL, message_id TEXT NOT NULL, " +
        "done INTEGER NOT NULL, busy_until INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (sub_id, event_id))",
    );
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS used_confirmations (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS draft (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS writes (at INTEGER NOT NULL)");
  }

  private read(): StoredDraft | null {
    const row = this.ctx.storage.sql.exec<{ body: string }>("SELECT body FROM draft WHERE id = 1").toArray()[0];
    return row ? (JSON.parse(row.body) as StoredDraft) : null;
  }

  private save(draft: StoredDraft): void {
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO draft (id, body) VALUES (1, ?)", JSON.stringify(draft));
  }

  private remove(): void {
    this.ctx.storage.sql.exec("DELETE FROM draft");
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

  viewDraft(): Draft {
    return view(this.read());
  }

  // Set the customer and/or add products. A product already in the draft gets
  // its quantity added. All of the change is applied, or none of it.
  async addToDraft(change: { customer?: string; items?: DraftItem[] }): Promise<DraftResult> {
    const now = Date.now();
    const draft = this.read() ?? { customer: null, items: [], updatedAt: now, order: null, submittingUntil: 0 };
    // Refused while a submit is unfinished, however long it takes: when it
    // succeeds the draft is removed, and anything added meanwhile would be lost.
    if (draft.submittingUntil > 0) {
      return { ok: false, reason: draft.submittingUntil > now ? BEING_SUBMITTED : UNFINISHED };
    }

    const items = draft.items.map((item) => ({ ...item }));
    for (const added of change.items ?? []) {
      const existing = items.find((item) => item.product.toLowerCase() === added.product.toLowerCase());
      if (existing) existing.quantity += added.quantity;
      else items.push({ ...added });
    }
    if (items.length > MAX_DRAFT_ITEMS) {
      return { ok: false, reason: `A draft holds at most ${MAX_DRAFT_ITEMS} products. Nothing was added.` };
    }
    const tooMany = items.find((item) => item.quantity > MAX_QUANTITY);
    if (tooMany) {
      return {
        ok: false,
        reason: `"${tooMany.product}" would reach ${tooMany.quantity} units; the limit is ${MAX_QUANTITY}. Nothing was added.`,
      };
    }

    const next = { ...draft, customer: change.customer ?? draft.customer, items, updatedAt: now };
    this.save(next);
    // One alarm per object; every change moves it 24 hours ahead.
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return { ok: true, draft: view(next) };
  }

  clearDraft(): DraftResult {
    const draft = this.read();
    if (draft && draft.submittingUntil > Date.now()) return { ok: false, reason: BEING_SUBMITTED };
    this.remove();
    return { ok: true, draft: view(null) };
  }

  // Lock the draft for one submit and hand it out. Of two simultaneous
  // submits, only one gets it. The draft is NOT removed here.
  startSubmit(today: string): SubmitStart {
    const now = Date.now();
    const draft = this.read();
    if (!draft) return { ok: false, reason: "There is no draft to submit. Add to it first with add_to_draft." };
    if (draft.submittingUntil > now) return { ok: false, reason: BEING_SUBMITTED };
    if (!draft.customer || draft.items.length === 0) {
      const missing = [!draft.customer && "a customer", draft.items.length === 0 && "at least one product"];
      return { ok: false, reason: `The draft still needs ${missing.filter(Boolean).join(" and ")}. Use add_to_draft.` };
    }
    const order = draft.order ?? {
      number: `SO-${today.replace(/-/g, "")}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      date: today,
    };
    const locked = { ...draft, order, submittingUntil: now + SUBMIT_LOCK_MS };
    this.save(locked);
    return { ok: true, draft: view(locked), orderNumber: order.number, orderDate: order.date };
  }

  // The order is saved: only now is the draft removed.
  finishSubmit(orderNumber: string): void {
    if (this.read()?.order?.number === orderNumber) this.remove();
  }

  // The order was not saved (or we don't know): keep the draft and unlock it.
  releaseSubmit(orderNumber: string): void {
    const draft = this.read();
    if (draft?.order?.number === orderNumber) this.save({ ...draft, submittingUntil: 0 });
  }

  // ---- Event subscriptions. Expired ones are dropped when next looked at. ----

  subscriptions(name?: string): Subscription[] {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM subscriptions WHERE expires_at <= ?", Date.now());
    return sql
      .exec<{ id: string; name: string; url: string; secret: string; expires_at: number }>(
        "SELECT * FROM subscriptions",
      )
      .toArray()
      .filter((row) => !name || row.name === name)
      .map(({ expires_at, ...row }) => ({ ...row, expiresAt: expires_at }));
  }

  // Add or refresh. False if it would be one too many.
  subscribe(sub: Subscription): boolean {
    const others = this.subscriptions().filter((s) => s.id !== sub.id);
    if (others.length >= MAX_SUBSCRIPTIONS) return false;
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO subscriptions (id, name, url, secret, expires_at) VALUES (?, ?, ?, ?, ?)",
      sub.id,
      sub.name,
      sub.url,
      sub.secret,
      sub.expiresAt,
    );
    return true;
  }

  unsubscribe(id: string): void {
    this.ctx.storage.sql.exec("DELETE FROM subscriptions WHERE id = ?", id);
  }

  unsubscribeAll(): void {
    this.ctx.storage.sql.exec("DELETE FROM subscriptions");
  }

  // Asked just before a send. This object runs one call at a time, so of two
  // consumers holding the same event only one is told to send. The message id
  // is made once per subscription and event, and reused by every retry.
  claimDelivery(subscriptionId: string, eventId: string): Claim {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    sql.exec("DELETE FROM deliveries WHERE at <= ?", now - REMEMBER_MS);
    const [row] = sql
      .exec<{ message_id: string; done: number; busy_until: number }>(
        "SELECT message_id, done, busy_until FROM deliveries WHERE sub_id = ? AND event_id = ?",
        subscriptionId,
        eventId,
      )
      .toArray();
    if (row?.done) return { status: "done" };
    if (row && row.busy_until > now) return { status: "busy" };
    const messageId = row?.message_id ?? `msg_${crypto.randomUUID().replace(/-/g, "")}`;
    sql.exec(
      "INSERT OR REPLACE INTO deliveries (sub_id, event_id, message_id, done, busy_until, at) VALUES (?, ?, ?, 0, ?, ?)",
      subscriptionId,
      eventId,
      messageId,
      now + SEND_LEASE_MS,
      now,
    );
    return { status: "send", messageId };
  }

  // done: accepted, or refused for good. Otherwise a retry may claim it again.
  finishDelivery(subscriptionId: string, eventId: string, done: boolean): void {
    this.ctx.storage.sql.exec(
      "UPDATE deliveries SET done = ?, busy_until = 0 WHERE sub_id = ? AND event_id = ?",
      done ? 1 : 0,
      subscriptionId,
      eventId,
    );
  }

  // A confirmation works once: true the first time its id is seen.
  useConfirmation(id: string, ttlMs: number): boolean {
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM used_confirmations WHERE expires_at <= ?", Date.now());
    if (sql.exec("SELECT 1 FROM used_confirmations WHERE id = ?", id).toArray().length > 0) return false;
    sql.exec("INSERT INTO used_confirmations (id, expires_at) VALUES (?, ?)", id, Date.now() + ttlMs);
    return true;
  }

  // Drops a draft nobody has changed for 24 hours.
  override async alarm(): Promise<void> {
    const draft = this.read();
    if (!draft) return;
    // Never remove a draft in the middle of a submit: if the save fails, the
    // draft must still be there. Look again when the lock has run out.
    if (draft.submittingUntil > Date.now()) {
      await this.ctx.storage.setAlarm(draft.submittingUntil);
      return;
    }
    const expiresAt = draft.updatedAt + DRAFT_TTL_MS;
    if (Date.now() >= expiresAt) this.remove();
    else await this.ctx.storage.setAlarm(expiresAt);
  }
}
