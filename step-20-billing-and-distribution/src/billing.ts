// Plans, usage and payment (step 20). The server decides on every call whether
// the company's plan allows it; payment happens on Stripe's own page; and the
// plan changes only when Stripe's signed webhook says so.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { billingCompany, forTenant, type TenantScope } from "./db";
import { errorClass, logEvent } from "./observe";
import {
  BACKGROUND_TOOLS,
  isPaidPlan,
  PLANS,
  resetDate,
  toolUnits,
  usagePeriod,
  type PaidPlan,
  type PlanCode,
} from "./plans";
import { createCheckoutSession, verifySignature } from "./stripe";
import { companyObjectName, type TenantContext } from "./tenant";

// A call that would use this share of the month's units asks first.
export const LARGE_SHARE = 0.1;

export const BILLING_SQL = {
  plan: "SELECT plan, last_event_at::text AS last_event_at FROM sales.company_plan WHERE org_id = $1",
  addSession:
    "INSERT INTO sales.checkout_sessions (org_id, session_id, plan, created_by) VALUES ($1, $2, $3, $4) " +
    "ON CONFLICT DO NOTHING",
  session: "SELECT plan, ended_at IS NOT NULL AS ended FROM sales.checkout_sessions WHERE org_id = $1 AND session_id = $2",
  // Said once a subscription has ended, so a payment for it can't bring the plan back.
  markEnded:
    "UPDATE sales.checkout_sessions SET ended_at = now() WHERE org_id = $1 AND subscription_id = $2 AND ended_at IS NULL",
  // FOR SHARE: a cancellation (which updates this row) waits until the work that
  // read the plan has committed, so a check and the write after it can't be split.
  lockedPlan: "SELECT plan FROM sales.company_plan WHERE org_id = $1 FOR SHARE",
  linkSubscription: "UPDATE sales.checkout_sessions SET subscription_id = $3 WHERE org_id = $1 AND session_id = $2",
  once: "INSERT INTO sales.stripe_events (org_id, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
  // Applied only if no newer event has set the plan already.
  paid:
    "INSERT INTO sales.company_plan (org_id, plan, subscription_id, last_event_at) VALUES ($1, $2, $3, $4) " +
    "ON CONFLICT (org_id) DO UPDATE SET plan = excluded.plan, subscription_id = excluded.subscription_id, " +
    "last_event_at = excluded.last_event_at, updated_at = now() " +
    "WHERE company_plan.org_id = $1 AND company_plan.last_event_at <= excluded.last_event_at",
  // Only for the subscription the plan came from: ending an old one changes nothing.
  ended:
    "UPDATE sales.company_plan SET plan = 'free', subscription_id = NULL, last_event_at = $3, updated_at = now() " +
    "WHERE org_id = $1 AND subscription_id = $2 AND last_event_at <= $3",
};

export interface CompanyPlan {
  plan: PlanCode;
  lastEventAt: string;
}

export async function companyPlan(scope: TenantScope): Promise<CompanyPlan> {
  const row = await forTenant(scope, async (db) =>
    (await db.query<{ plan: PlanCode; last_event_at: string }>(BILLING_SQL.plan, [scope.orgId])).rows[0],
  );
  return { plan: row?.plan ?? "free", lastEventAt: row?.last_event_at ?? "0" };
}

// For work that writes in a transaction of its own: read the plan inside it and
// hold the row until the transaction ends. No row means Free.
export async function planAllowsInTransaction(db: Client, orgId: string): Promise<boolean> {
  const row = (await db.query<{ plan: PlanCode }>(BILLING_SQL.lockedPlan, [orgId])).rows[0];
  return PLANS[row?.plan ?? "free"].backgroundWork;
}

// Background work re-checks this right before it does anything.
export async function planAllowsBackgroundWork(scope: TenantScope): Promise<boolean> {
  return PLANS[(await companyPlan(scope)).plan].backgroundWork;
}

function usage(orgId: string) {
  return env.COMPANY_USAGE.getByName(companyObjectName(orgId));
}

export async function usedThisMonth(orgId: string): Promise<number> {
  return usage(orgId).used(usagePeriod());
}

// Off for a ChatGPT directory listing, which may not sell or promote a plan.
export function upgradeLinksOn(): boolean {
  // The generated type is the configured value, so widen it to compare.
  return (env.UPGRADE_LINKS as string) !== "off";
}

export function nextPlan(plan: PlanCode): PaidPlan | null {
  return plan === "free" ? "pro" : plan === "pro" ? "team" : null;
}

// The Checkout page for this company, made on the server, and the record that
// ties it to the company. Only an owner or admin may have one.
export async function checkoutUrl(tenant: TenantContext, plan: PaidPlan): Promise<string> {
  if (tenant.role !== "admin") throw new Error("Only a company owner or admin can change the plan.");
  const { lastEventAt } = await companyPlan(tenant);
  // The same company, plan and day get the same page, so refusals don't pile up sessions.
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${tenant.orgId}|${plan}|${lastEventAt}|${new Date().toISOString().slice(0, 10)}`),
  );
  const key = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const session = await createCheckoutSession(plan, `checkout-${key}`);
  await forTenant(tenant, (db) => db.query(BILLING_SQL.addSession, [tenant.orgId, session.id, plan, tenant.userId]));
  return session.url;
}

// What to add to a refusal so the person can act on it. Never inside a widget.
async function howToUpgrade(tenant: TenantContext, plan: PlanCode): Promise<string> {
  const next = nextPlan(plan);
  if (!upgradeLinksOn() || !next) return "";
  if (tenant.role !== "admin") return " A company owner or admin can upgrade the plan.";
  try {
    const url = await checkoutUrl(tenant, next);
    return ` To upgrade to ${PLANS[next].name}, open this link in your browser: ${url}`;
  } catch (error) {
    console.error(`No upgrade link (request ${tenant.requestId}):`, errorClass(error));
    return " Call upgrade_plan to upgrade.";
  }
}

export type Charge =
  | { ok: true; units: number; limit: number; used: number; plan: PlanCode; refund: () => Promise<void> }
  | { ok: false; reason: string };

// The check at the start of every tool call: does the plan include this, and
// is there room this month? The units are reserved before the tool runs.
export async function chargeCall(tenant: TenantContext, tool: string, args: unknown): Promise<Charge> {
  const { plan } = await companyPlan(tenant);
  const { name, monthlyUnits: limit, backgroundWork } = PLANS[plan];
  if (BACKGROUND_TOOLS.has(tool) && !backgroundWork) {
    return {
      ok: false,
      reason: `Sales reports and bulk imports are not part of the ${name} plan. Nothing was done.${await howToUpgrade(tenant, plan)}`,
    };
  }
  const units = toolUnits(tool, args);
  const period = usagePeriod();
  const taken = await usage(tenant.orgId).take(period, units, limit);
  if (!taken.allowed) {
    return {
      ok: false,
      reason:
        `Your company has used ${taken.used} of the ${limit} units in the ${name} plan this month, and this needs ` +
        `${units}. Nothing was done. The count starts again on ${resetDate()}.${await howToUpgrade(tenant, plan)}`,
    };
  }
  return {
    ok: true,
    units,
    limit,
    used: taken.used,
    plan,
    refund: async () => {
      if (units > 0) await usage(tenant.orgId).refund(period, units);
    },
  };
}

// ---- Stripe's webhook ----

interface StripeEvent {
  id?: unknown;
  type?: unknown;
  created?: unknown;
  livemode?: unknown;
  data?: { object?: Record<string, unknown> };
}

const ENDED = new Set(["canceled", "unpaid", "incomplete_expired"]);
const reply = (status: number, outcome: string) => Response.json({ outcome }, { status });

export async function handleStripeWebhook(request: Request): Promise<Response> {
  const payload = await request.text();
  if (payload.length > 256 * 1024) return reply(413, "too large");
  if (!(await verifySignature(payload, request.headers.get("stripe-signature")))) return reply(400, "bad signature");

  let event: StripeEvent;
  try {
    event = JSON.parse(payload) as StripeEvent;
  } catch {
    return reply(400, "bad body");
  }
  const { id, type, created, livemode } = event;
  const object = event.data?.object;
  if (typeof id !== "string" || typeof type !== "string" || typeof created !== "number" || !object) {
    return reply(400, "bad event");
  }
  // This server is test mode only.
  if (livemode !== false) return reply(400, "live events are refused");

  const objectId = typeof object.id === "string" ? object.id : "";
  const outcome = async (status: number, text: string, orgId?: string) => {
    logEvent("stripe_webhook", { type: type.slice(0, 60), outcome: text, org: orgId });
    return reply(status, text);
  };

  if (type === "checkout.session.completed") {
    const subscription = typeof object.subscription === "string" ? object.subscription : null;
    if (object.payment_status !== "paid" || !subscription) return outcome(200, "ignored: not paid");
    // The company comes from the record made when the session was created.
    const company = await billingCompany("session", objectId);
    if (!company) return outcome(200, "ignored: unknown session");
    const text = await forTenant(company, async (db) => {
      const first = await db.query(BILLING_SQL.once, [company.orgId, id]);
      if (!first.rowCount) return "already handled";
      const row = (await db.query<{ plan: string; ended: boolean }>(BILLING_SQL.session, [company.orgId, objectId])).rows[0];
      const plan = row?.plan;
      if (!isPaidPlan(plan)) return "ignored: unknown session";
      // The same second as its cancellation, but too late: the subscription is over.
      if (row?.ended) return "ignored: that subscription has ended";
      await db.query(BILLING_SQL.linkSubscription, [company.orgId, objectId, subscription]);
      const changed = await db.query(BILLING_SQL.paid, [company.orgId, plan, subscription, created]);
      return changed.rowCount ? `plan is now ${plan}` : "ignored: older than the current plan";
    });
    return outcome(200, text, company.orgId);
  }

  const ends =
    type === "customer.subscription.deleted" ||
    (type === "customer.subscription.updated" && typeof object.status === "string" && ENDED.has(object.status));
  if (!ends) return outcome(200, "ignored");

  const company = await billingCompany("subscription", objectId);
  // Not seen yet: its checkout event may still be on the way. A failure makes
  // Stripe send this again, so a cancellation is never lost.
  if (!company) return outcome(503, "unknown subscription, send again");
  const text = await forTenant(company, async (db) => {
    const first = await db.query(BILLING_SQL.once, [company.orgId, id]);
    if (!first.rowCount) return "already handled";
    await db.query(BILLING_SQL.markEnded, [company.orgId, objectId]);
    const changed = await db.query(BILLING_SQL.ended, [company.orgId, objectId, created]);
    return changed.rowCount ? "plan is now free" : "ignored: not the current subscription";
  });
  return outcome(200, text, company.orgId);
}
