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

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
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
