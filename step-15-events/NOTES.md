# Step 15 notes

Live server: https://learn-mcp-step-15.psqasim2.workers.dev/mcp

## Resources

This step is on the same second free Cloudflare account as step 14.

| Resource | Step 15 has its own | Name |
| --- | --- | --- |
| Worker | yes | `learn-mcp-step-15` |
| Events queue | yes | `learn-mcp-step-15-events` |
| Import queue and dead-letter queue | yes | `learn-mcp-step-15-order-imports`, `learn-mcp-step-15-order-imports-dlq` |
| Workflow | yes | `learn-mcp-step-15-sales-report` |
| Durable Object | yes | `UserState` |
| D1 (sign-in data) | yes | `learn-mcp-step-15-auth` |
| KV (company settings cache) | yes | `learn-mcp-step-15-settings` |
| Hyperdrive, both configs | **no, shared with step 14** | `learn-mcp-step-14-db`, `learn-mcp-step-14-enterprise-db` |
| Neon branch | **no, shared with steps 8 to 14** | `step-08` |

The Neon branch is shared because the free plan's branch limit is reached, and the Hyperdrive configs because they point at that same branch. This step adds one migration, `db/migrations/0016`, applied to both live databases: the `sales.event_outbox` table (row-level security forced) and a `monthly_target` company setting.

## The two events

| Event | Payload | When |
| --- | --- | --- |
| `order.created` | order number, total, customer name | `create_order` or `submit_draft` saves an order |
| `sales.threshold_reached` | month, total, threshold | the current month's sales first reach the company's `monthlyTarget` |

- **Trigger them.** An admin sets the target with `update_company_settings`, then anyone records an order. A target of 0 (the default) means no threshold event.
- **Once.** The threshold event is raised once per company, month and target. Changing the target allows one more.
- **Not raised** by bulk imports.

## How delivery works

1. The order and its event are saved in **one transaction**, so there is no order without an event and no event for a rolled-back order.
2. After the commit the tool puts a "publish" message on the events queue and returns. It never waits for a client.
3. The queue consumer finds the company's members who subscribed and queues one message per event and subscriber.
4. Just before sending, it checks again that the subscriber is still a member. A removed member gets nothing and their subscriptions are deleted.
5. An hourly cron publishes anything whose message never reached the queue.

- **Duplicates.** Every event has an `eventId`, the same on every delivery, for the receiver to drop copies. The subscriber's object also lets only one consumer at a time send an event, and remembers for 7 days what was sent. Delivery is still at least once: if the server stops between the send and that record, it sends again.
- **Webhooks** are signed in the Standard Webhooks way. The `webhook-id` is a random message id, the same on every retry and not derived from the `eventId`, as the Events specification requires. A 410 or 413 answer stops the retries.
- **Delivery modes:** poll (`events/poll`) and webhook (`events/subscribe`). Push (`events/stream`) is left out, because this Worker is stateless.
- **Webhook URLs** must be public `https` addresses on port 443, redirects are not followed, and the endpoint must answer a challenge before it is accepted.

## Where the state lives, and the trade-off

- **Subscriptions** live in each user's `UserState` object, as the step asks. It keeps them private to one person and one company, and removal is simple. The cost: to publish, the server asks every member's object. One object per company would be a single call, but would mix people's webhook secrets in one place.
- **"Already sent" for the threshold** is a unique key on the event row in Neon, **not** in `UserState` as the step suggests. The threshold belongs to the company, not to one user, and the row is written in the same transaction as the order that crossed it.

## Client support status

- The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix), read on 8 December 2026, listed ChatGPT for Events (webhook) and listed no support for Claude (web or Desktop).
- In the live test **neither client called `events/list`, `events/poll` or `events/subscribe`**. Both used the `list_recent_events` tool.
- Asked to "notify me automatically whenever a new order is created", ChatGPT answered that real-time notifications are not supported through the available integration, and offered a daily check instead (`chatgpt-notify.png`).
- So the extension's methods and webhook delivery were exercised by tests, not by either client.

## The example flow: event, then report

1. An order takes the month past its target, which raises `sales.threshold_reached`.
2. "What happened lately?" calls `list_recent_events`, whose answer points the model to the matching sales tools.
3. "The monthly target was reached. Show me this year's sales by month" opens the sales chart.

The person starts steps 2 and 3. Nothing starts by itself in these clients.

## What happened in the clients (8 December 2026)

Both signed in as the same person, the company's admin.

| Client | Target set | Result |
| --- | --- | --- |
| Claude (web) | 10,000 | order of 15,500; both events listed; monthly chart |
| ChatGPT | 20,000 | second order of 15,500; December at 31,000, a second threshold event; monthly chart |

## Checks

- All 420 tests in 27 files pass on the real Neon test databases, in a copy holding only the files to be committed, after a clean install and typecheck.
- `test/events.test.ts` covers: the small payload and no event after a rollback; a failed queue send recovered by the sweep; the threshold raised once; unsafe URLs, weak secrets and a failed challenge refused; a signed delivery sent once although the message arrived twice; one send when two consumers hold the same event; refused private and special-purpose addresses; retries and stopping on 410; a removed user; **no delivery, list or poll across companies, and a forged message naming another company's event refused**.
- Isolation between two companies was shown by tests, not by hand with a second live account.

## Limits

- After the queue's 4 retries a webhook is abandoned and logged. The event stays readable by `events/poll` and `list_recent_events`, but is not sent again.
- Someone removed in the moment between the membership check and the send still gets that one event.
- The webhook host's address is checked by DNS before sending, but a Worker can't connect to the checked address as the specification asks, so DNS rebinding is not fully closed.
- Changing a subscription's secret has no overlap period with both signatures.
- A new webhook subscription starts from now; it does not replay older events.
- At most 5 subscriptions per user, each lasting from 5 minutes to 1 day unless refreshed.

## Second-AI review (ChatGPT, 8 December 2026)

It read the code from a zip without the screenshots, and could not run the tests because the dependencies did not install there. It found no cross-company or cross-user access. Score 6 of 10, given before these changes.

| Finding | What changed |
| --- | --- |
| Two consumers could send the same event twice | fixed: a claim in the subscriber's object; tested |
| Two publish runs could queue two messages for one event | fixed by the same claim, with one `webhook-id` for both |
| An exhausted webhook is never retried | no change: the specification asks for bounded retries; now logged and listed under Limits |
| `webhook-id` should be the `eventId` | no change: the specification says it "MUST NOT be derived from `eventId`" |
| Address filter incomplete; DNS rebinding | more special-purpose ranges refused and tested; rebinding stays a limit |
| A member removed during a delivery could still get it | the membership check now comes after the DNS lookup |
| Challenge not compared in constant time | fixed |

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | the two events listed in Claude |
| `claude-chart.png` | the chart asked for after the target was reached |
| `chatgpt.png` | the events listed in ChatGPT |
| `chatgpt-target-confirm.png`, `chatgpt-target-saved.png` | setting the target |
| `chatgpt-order-confirm.png` | recording the order |
| `chatgpt-chart.png` | the monthly chart |
| `chatgpt-notify.png` | the client support answer for automatic notifications |

## Done when

- A saved order raises an event without slowing the order down.
- A subscriber gets each event signed, and can ignore a copy.
- A company never receives or lists another company's events.
- A client without the extension can still ask what happened.

## Reflection (in my words)

- **What I learned:** saving the event in the same transaction as the order, and sending it later, means a failed send loses nothing.
- **What was hard and how I got past it:** neither client subscribed, so a plain tool gave both the same events, and tests covered the webhook path.
- **What I will learn next on my own:** how to run a small webhook receiver and verify the signatures from the other side.
