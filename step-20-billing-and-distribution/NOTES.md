Live server: https://learn-mcp-step-20.psqasim2.workers.dev/mcp

# Step 20 notes: plans, usage limits and a payment that happens outside the chat

## What changed from step 19

- **Three plans**, stored in Neon (`billing.plans`) and mirrored in `src/plans.ts`; a test fails if the two differ.

  | Plan | Price a month | Units a month | Reports and bulk imports |
  | --- | --- | --- | --- |
  | Free | 0 USD | 20 | no |
  | Pro | 29 USD | 2,000 | yes |
  | Team | 99 USD | 10,000 | yes |

  A tool call costs 1 unit, a dashboard 5, a bulk import or a report of up to half a year 25, a longer report 500. `get_my_plan`, `upgrade_plan` and the two status tools cost 0, so a company at its limit can still see why and upgrade. The prices and limits are my own teaching figures: I have not compared them with a real Cloudflare or Neon bill.
- **A check on every tool call**, in `src/guard.ts` (so a new tool cannot skip it): read the company's plan, then reserve the units in a Durable Object named `org:<orgId>` (`src/company-usage.ts`). That object handles one call at a time, so twenty calls at once are counted one after another. A call that does nothing (refused, or only asking a question) gives its units back.
- **Two new tools.** `get_my_plan` (read-only, with a small screen: numbers only, no checkout) and `upgrade_plan` (owner or admin only). `upgrade_plan` returns `input_required` with a URL-mode elicitation to Stripe Checkout when the client declares URL elicitation, and a plain link otherwise.
- **A refusal at the limit** says what was used, what the call needed, when the count restarts and, for an owner or admin, a Stripe link. A member is told to ask an admin.
- **A question before a large call.** A report that would use at least a tenth of the month's units asks first (form-mode elicitation, or the two-call token for clients without forms), with the step 16 sealed `requestState`. It names how many units it uses and how many would be left.
- **Stripe** (`src/stripe.ts`, test mode only: a key that does not start with `sk_test_` is refused). Checkout sessions are made on the server and recorded against the company in `sales.checkout_sessions`. The webhook (`/billing/webhook`, `src/billing.ts`) checks Stripe's signature, refuses live events, finds the company only from that record, applies each event once (`sales.stripe_events`) and ignores an event older than the one that set the plan (`last_event_at`). Stripe's event times are whole seconds, so a payment and a cancellation from the same second can't be ordered by time: when a subscription ends I also record that on its Checkout row (`ended_at`, migration `0020`), and a payment for an ended subscription is refused.
- **The webhook lookup.** No user is signed in, so forced row-level security hides the session record. Two `SECURITY DEFINER` functions are the only way past it: `billing.company_for_session` and `billing.company_for_subscription`, each taking one Stripe ID and returning one company ID. `test/data-matrix.test.ts` fails if any other such function exists in any non-system schema of the shared or the dedicated test database; it does not look at other databases.
- **Background work re-checks the plan.** The queue consumer reads the plan again inside the transaction that writes the orders, the report Workflow does so at three points (start, save, and publication after the approval wait), and the publication check holds the plan row (`FOR SHARE`) until it commits, so a cancellation lands after the write and never between the check and the write. A cancelled company gets no more of it: the import is stopped with a reason, the report is refused.
- **A setting for a ChatGPT listing.** `UPGRADE_LINKS=off` removes `upgrade_plan` and every upgrade link, and `get_my_plan` then shows usage and the limit but no plan name; limits stay. A refusal at the limit still names the plan. It is a variable in `cloudflare.config.ts`; the deployed server has it `on`.
- **`DISTRIBUTION.md`** has the directory checklist for both clients, the listing draft, a privacy policy and terms draft, the reviewer account plan, the screenshots needed and what is still missing. Nothing was submitted.

## Moved to the Cloudflare CLI

This step builds and deploys with `cf` 1.1.0 and Cloudflare's Vite plugin instead of Wrangler (`cloudflare.config.ts`, `vite.config.mts`, `@cloudflare/vitest-plugin`). I converted the copy of step 19 with `cf migrate` and fixed what it left: the Durable Object and Workflow bindings, the `?raw` import of the skill file, and the types (`cf workers types`). Steps 1 to 19 stay on Wrangler. The full suite passed on this setup before any billing code was added (31 files, 489 tests).

## Choices worth explaining

- **Why usage is counted in a Durable Object and not in Neon.** Neon would need a transaction and a lock for every call. The object is one place, one call at a time.
- **Why the plan is read from Neon on every call.** It costs one more short database transaction per call. I accepted that so that a cancellation applies on the next call: two tests had to be given longer time limits because ten calls in a row now take longer.
- **Why two lookup functions and not a table the webhook can read.** A table readable without a company would be readable by every query. A function that takes one ID and returns one company ID exposes nothing else.
- **A cancellation that arrives before its payment** gets a 503, so Stripe sends it again, and it is not lost.

## Limits I know about

- A cancellation can still be applied in the wrong order if the cancelled subscription is not the one the plan came from and arrives in the same second as another payment; I did not build a way to ask Stripe for the subscription's current state.
- Going from Pro to Team starts a second subscription; the first is not cancelled, and ending it later changes nothing, because only the subscription the plan came from can end the plan.
- Only `canceled`, `unpaid` and `incomplete_expired` end a plan. A late payment (`past_due`) does not.
- No customer portal, no invoices, no proration, no tax.
- The limit is per calendar month in UTC, with no rollover.
- Prices and limits are not checked against real costs. Stripe is in test mode only.
- ChatGPT's directory forbids selling or promoting subscriptions, requires a reviewer sign-in without Google and rejects demo products. `DISTRIBUTION.md` lists what is missing.

## Tests

`test/billing.test.ts` has 23 tests against the real test databases, a real Durable Object and the real webhook route (only Stripe's API is replaced):

| Attack or case | Result |
| --- | --- |
| A member upgrades the company | refused, no session made |
| Webhook with a wrong, old or live-mode signature | refused |
| Session of company A with metadata naming company B | only A changes |
| Unknown session, or an unpaid one | nothing changes |
| The same event twice | applied once |
| An older event after a newer one, and a replayed payment after a cancellation | does not undo or redo |
| A cancellation seen before its payment | asked again (503) |
| Twenty calls at once with five units left | exactly five run |
| One company at its limit | another company is not affected |
| A Free company asks for a report | refused, costs nothing |
| A large report | asks first; saying nothing costs nothing |
| Import queued, plan cancelled before the consumer runs | stopped, no order written |
| Report started, plan cancelled before the Workflow runs | refused by the Workflow |
| Report waiting for approval, plan cancelled, then approved | not published; ends as refused |
| A payment from the same second as its cancellation | refused, the plan stays Free |

Other test files were changed only where this step changes what they check: the other test companies are given the Team plan in the seed (the Free plan's 20 units would stop them), the billing tables are in the row-level-security check, and the write-rate-limit test knows about `upgrade_plan`. A new observability test checks that nothing runs when the plan cannot be checked and that no error text leaks into the log.

CI (`.github/workflows/step-20.yml` at the repository root) runs the architecture check, the type check and the whole suite on push.

## Tried by hand in both clients (11 December 2026, Stripe test mode)

One company, on Free to begin with, used from Claude and then from ChatGPT with the same sign-in.

| What I did | Claude | ChatGPT |
| --- | --- | --- |
| Used the 20 free units, then asked for orders | `claude-limit.png`: refused, the count restarts on 2027-01-01 | `chatgpt-limit.png`: "Free plan limit reached", 0 of 20 left |
| Asked to upgrade | the link opened Stripe's test Checkout; paid with Stripe's test card; `claude-payment-done.png` is the page it returns to | `chatgpt-upgrade.png`: a Stripe Checkout button and "Payment pending: not upgraded yet" |
| Asked for the plan after paying | `claude.png`: Pro, 20 of 2000 | `chatgpt.png`: Pro, 20 of 2000 (the other client's 20 units are in the count: it is one company) |
| A 12-month report on Pro | `claude-confirm.png`: asks to type RUN, says it uses 500 of 2000 units and 1480 would be left | not tried |
| Cancelled the subscription in Stripe's dashboard, then asked for the plan | | `chatgpt-free-after-cancel.png`: back on Free, 20 of 20 |

What the screenshots do not show: in Claude's limit answer the model paraphrased the refusal and did not repeat the upgrade link itself. It said it had not started an upgrade and would if asked. The link is in the tool's text; whether a model repeats it is up to the model.

## Resources

| Resource | Step 20 |
| --- | --- |
| Worker | `learn-mcp-step-20` |
| D1 (sign-in) | `learn-mcp-step-20-auth` |
| KV | `learn-mcp-step-20-settings` |
| Queues | `learn-mcp-step-20-order-imports`, `-order-imports-dlq`, `-events` |
| Workflow | `learn-mcp-step-20-sales-report` |
| Durable Objects | `UserState`, `CompanyUsage` (new) |
| Rate limit namespace | 2001 |
| Stripe | test-mode products Pro and Team; webhook endpoint `/billing/webhook` |
| Neon and Hyperdrive | shared, see below |

Limits of the free plans, and what I did:

- Neon allows 10 branches and all are used, so this step uses the same branch (`step-08`) and the same two Hyperdrive configs as steps 14 to 19. The two migrations (`0019_billing.sql`, `0020_subscription_ended.sql`) are additive and were applied to both databases of that branch. Earlier steps keep working: they never read the new tables.
- Cloudflare allows 5 cron triggers per account and earlier steps hold them, so this step has **no cron**. Events are still published when they happen.
- The first deploy failed twice with Cloudflare API errors (the Worker was reported missing right after upload, then the Workflow could not be registered). A later deploy succeeded without any change, so I treat both as temporary errors on Cloudflare's side.
- Secrets (set by me with `cf workers secrets update`): `BETTER_AUTH_SECRET`, `REQUEST_STATE_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.

## Screenshots

| File | Client | Shows |
| --- | --- | --- |
| `claude-limit.png` | Claude | the Free plan's 20 units are used up and a call is refused |
| `claude-payment-done.png` | browser | the page Stripe's test Checkout returns to |
| `claude.png` | Claude | `get_my_plan` after the test-mode upgrade: Pro, 20 of 2000 |
| `claude-confirm.png` | Claude | a 12-month report asks to type RUN and says it uses 500 of 2000 units |
| `chatgpt-limit.png` | ChatGPT | "Free plan limit reached", 0 of 20 left |
| `chatgpt-upgrade.png` | ChatGPT | the Stripe Checkout button, "Payment pending" |
| `chatgpt.png` | ChatGPT | the plan after paying: Pro, 20 of 2000 |
| `chatgpt-free-after-cancel.png` | ChatGPT | after cancelling in Stripe: back on Free |

## Reflection (in my words)

- What I learned: how a paid MCP product works end to end. The server counts each company's usage and checks its plan on every call, a payment happens on Stripe's own page and never in the chat, and the plan changes only when Stripe's signed webhook arrives. I saw the same company get refused in Claude, upgrade through ChatGPT's Stripe button, and then see the Pro plan in both clients.
- What was hard and how I got past it: the webhook has no signed-in user, so row-level security hides the record that says which company a payment belongs to. I solved it with two narrow database functions that return only a company id, and wrote attack tests (a payment for company A cannot change company B, duplicate and out-of-order events, twenty calls at once). The Cloudflare deploy also failed twice with API errors that went away on a retry.
- What I will learn next on my own: how to handle upgrades from Pro to Team without leaving two subscriptions, late payments (`past_due`), and how a real directory listing handles billing.
