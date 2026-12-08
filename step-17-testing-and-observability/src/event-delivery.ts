// The events queue: the second half of the outbox.
//
// "publish": read a company's unpublished events, find who in that company
// subscribed, and send one "deliver" message per event and subscriber.
// "deliver": send one event to one webhook.
//
// Delivery is at least once. The subscriber's object remembers what it was
// sent, and every event keeps its eventId, so a receiver can drop a copy.
//
// Subscriptions live per user, so fanning out asks each member's object. The
// members come from D1 at that moment: someone removed from the company is
// simply not asked, and "deliver" checks again before it sends.
import { inSpan } from "./observe";
import { z } from "zod";
import { forTenant } from "./db";
import { EVENT_NAMES, EVENT_SQL, occurrence, type EventRow } from "./events";
import { companyTier, resolveTenant, tenantObjectName, type TenantContext } from "./tenant";
import { destinationProblem, post } from "./webhooks";

const envelope = { orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string().min(1) };

export const eventMessageSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("publish"), ...envelope }),
  // userId here is the subscriber.
  z.object({
    kind: z.literal("deliver"),
    ...envelope,
    eventId: z.uuid(),
    name: z.enum(EVENT_NAMES),
    subscriptionId: z.string().min(1),
  }),
]);
export type EventMessage = z.infer<typeof eventMessageSchema>;

// A publish with no person behind it (the hourly sweep) says so in the log.
export const SWEEP_USER = "service:event-sweep";

const stateOf = (env: Env, orgId: string, userId: string) =>
  env.USER_STATE.getByName(tenantObjectName({ orgId, userId } as TenantContext));

async function publish(env: Env, message: Extract<EventMessage, { kind: "publish" }>): Promise<void> {
  const { orgId, requestId } = message;
  const tier = await companyTier(env.DB, orgId);
  const pending = await forTenant({ orgId, tier }, async (db) =>
    (await db.query<{ event_id: string; name: EventRow["name"] }>(EVENT_SQL.pending, [orgId])).rows,
  );
  if (pending.length === 0) return;
  const members = (
    await env.DB.prepare("SELECT userId FROM member WHERE organizationId = ?").bind(orgId).all<{ userId: string }>()
  ).results;

  const deliveries: EventMessage[] = [];
  for (const { userId } of members) {
    const subscriptions = await stateOf(env, orgId, userId).subscriptions();
    for (const event of pending) {
      for (const sub of subscriptions.filter((s) => s.name === event.name)) {
        deliveries.push({
          kind: "deliver",
          orgId,
          userId,
          requestId,
          eventId: event.event_id,
          name: event.name,
          subscriptionId: sub.id,
        });
      }
    }
  }
  for (let i = 0; i < deliveries.length; i += 100) {
    await inSpan("queue.send deliveries", {}, () =>
      env.EVENTS_QUEUE.sendBatch(deliveries.slice(i, i + 100).map((body) => ({ body }))),
    );
  }
  // Only now: if anything above failed, the events are published again.
  await forTenant({ orgId, tier }, async (db) => {
    for (const event of pending) await db.query(EVENT_SQL.published, [orgId, event.event_id]);
  });
}

// Returns false when it is worth trying again.
async function deliver(env: Env, message: Extract<EventMessage, { kind: "deliver" }>): Promise<boolean> {
  const { orgId, userId, requestId, eventId, name, subscriptionId } = message;
  const state = stateOf(env, orgId, userId);
  const sub = (await state.subscriptions(name)).find((s) => s.id === subscriptionId);
  if (!sub) return true;
  const unsafe = await destinationProblem(sub.url);

  // After the slow lookup above, so that as little as possible lies between
  // this check and the send: is this person still in the company?
  const tenant = await resolveTenant(env.DB, { sub: userId, org: orgId }, "org", requestId);
  if (!tenant) {
    await state.unsubscribeAll();
    console.warn(`Event not sent: the subscriber is no longer a member (request ${requestId})`);
    return true;
  }
  if (unsafe) {
    console.error(`Event not sent: the webhook URL is no longer allowed (request ${requestId})`);
    return true;
  }

  // Read under the subscriber's own company: another company's event is not
  // visible here, whatever the message says.
  const row = await forTenant(tenant, async (db) => (await db.query<EventRow>(EVENT_SQL.find, [orgId, eventId])).rows[0]);
  if (!row || row.name !== name) return true;

  const claim = await state.claimDelivery(subscriptionId, eventId);
  if (claim.status !== "send") return claim.status === "done";
  let done = false;
  try {
    const response = await post({ url: sub.url, secret: sub.secret, subscriptionId }, claim.messageId, occurrence(row));
    // 410 and 413 say that trying again can't help.
    done = response.ok || response.status === 410 || response.status === 413;
  } finally {
    await state.finishDelivery(subscriptionId, eventId, done);
  }
  return done;
}

// The queue allows 4 retries (wrangler.jsonc). After the last one the webhook
// is abandoned; the event stays readable by events/poll and list_recent_events.
function retryLater(message: Message<unknown>, requestId: string): void {
  if (message.attempts > 4) console.error(`Gave up on an event message (request ${requestId})`);
  message.retry({ delaySeconds: Math.min(30 * message.attempts ** 2, 600) });
}

export async function consumeEvents(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const parsed = eventMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      console.error(`Unreadable message ${message.id} on ${batch.queue}; dropped.`);
      message.ack();
      continue;
    }
    try {
      const done =
        parsed.data.kind === "publish" ? (await publish(env, parsed.data), true) : await deliver(env, parsed.data);
      if (done) message.ack();
      else retryLater(message, parsed.data.requestId);
    } catch (error) {
      console.error(`Event message failed (request ${parsed.data.requestId}):`, error instanceof Error ? error.message : error);
      retryLater(message, parsed.data.requestId);
    }
  }
}

// Hourly: catches events whose "publish" message never got onto the queue.
export async function sweepEvents(env: Env): Promise<void> {
  const companies = (await env.DB.prepare("SELECT id FROM organization").all<{ id: string }>()).results;
  for (const { id } of companies) {
    await env.EVENTS_QUEUE.send({ kind: "publish", orgId: id, userId: SWEEP_USER, requestId: crypto.randomUUID() });
  }
}
