# Security: Stockroom sales assistant (step 16, billing added in step 20)

## What we protect

| Asset | Where it lives |
| --- | --- |
| Each company's sales, customers, policies, playbook, reports and events | Neon, row-level security forced |
| Who belongs to which company, sign-ins, OAuth clients and signing keys | D1 |
| Order drafts, webhook subscriptions and their secrets | one Durable Object per user per company |
| Server secrets | Wrangler secrets and Hyperdrive, never in git |

## Who might attack

- A stranger on the internet.
- A signed-in user of **another company**.
- A member of the company trying to do what only an admin may, or someone removed or demoted.
- **An outsider who can write text** the model later reads (a name, a document).
- A connected app or model that does something its user did not ask for.
- An endpoint registered to receive webhooks.

## Where they can get in

`/mcp` (tools, resources, skills, tasks, events), the sign-in and OAuth routes under `/api/auth/`, dynamic client registration, the invitation and consent pages, the widgets, the import and event queues, the report Workflow, the hourly cron, outgoing webhooks, and (step 20) the Stripe webhook at `/billing/webhook`.

## Risks, ranked, with the fix and the proof

Tests are in `test/`. "new" marks what step 16 added.

| # | Risk | Fix | Test |
| --- | --- | --- | --- |
| 1 | One company reads or changes another's data (guessed IDs, a company name sent as an argument) | The company comes only from the verified token; strict input schemas; `org_id` in every query **and** row-level security | `tenancy/cross-tenant`, `isolation`, `query-check`; `security`: "an argument that names a company" |
| 2 | A shared cache hands one company another's answer | Caller-dependent results are `cacheScope: "private"`; cache keys start with the company; Hyperdrive caching off | `skills`, `tenancy/cross-tenant` |
| 3 | A token for another server, from another issuer, forged or expired | Signature, issuer, audience (this `/mcp`) and expiry checked on every request; membership and role re-read from D1 | `security`: "tokens" (new), `auth` |
| 4 | The user's token is passed on to another service | No outgoing call carries it, and the token string is dropped before the MCP handler (new) | `security`: "never hands the user's token on" (`src/tenant.ts` `withTenant`) |
| 5 | A connected app does more than it was given | Scopes `stockroom:read` and `stockroom:write`; a changing tool without the write scope gets 403 `insufficient_scope`; subscribing, unsubscribing, and cancelling or answering a task are refused too (new) | `security`: "may only read" |
| 6 | A destructive or irreversible action runs without the user's yes | Confirmation for removing or inviting a member, replacing a playbook or policy document, clearing a draft, changing company settings (added in step 17), recording an order (`create_order`, `submit_draft`), importing and publishing a report (new) | `security`: the "asks" groups |
| 7 | A confirmation is forged, changed, reused or used by someone else | Sealed with HMAC and bound to company, user, tool and arguments; 5-minute expiry; one use (new) | `security`: changed, other arguments, other user, other company, expired, reused |
| 8 | Text in a record instructs the model | Record text is marked as data in every successful result (new); widgets never build HTML from text; destructive tools still ask | `security`: "shows an injected instruction as data"; `widgets` |
| 9 | Background work acts for someone removed or demoted | Membership and role re-checked right before each write or send; the hourly sweep has its own identity | `imports` (removed, demoted), `reports` (demoted approver), `tasks` (removed starter), `events` (removed subscriber) |
| 10 | A webhook URL reaches an internal address, or events go to a stranger | https, public host names and addresses only, no redirects, challenge before use, signed deliveries | `events` |
| 11 | Secrets in logs, errors or results | Errors to the model carry no SQL or connection details; secrets are never logged | `security`: "keeps secrets out" (new) |
| 12 | Abuse that runs up costs | 120 requests a minute per person (new), 20 writes a minute per person, 512 KB request limit counted on the bytes received (new), input length limits, 5 webhook subscriptions | `security`: "oversized request, and 429", "declares no length"; `draft`, `events` |
| 13 | Nobody can say who did what | Append-only audit log of every tool call: user, tool, time, outcome; no arguments or results. A changing tool is logged before it runs and does not run if that fails (new) | `security`: "the audit log" |

## Billing (step 20)

| Risk | Fix | Test (`billing`) |
| --- | --- | --- |
| A forged or replayed webhook gives away a plan | HMAC signature over the raw body, 5-minute tolerance, live events refused, each event ID applied once | "refuses a bad signature", "applied once" |
| A payment for one company changes another | The company comes from the session the server recorded, never from metadata; no company ID is sent to Stripe | "A's session changes only A" |
| Events out of order bring a cancelled plan back | The plan keeps the time of the event that set it; older events are ignored; a cancellation seen before its payment is asked for again | "older event", "before its payment" |
| Calls made at once pass the limit | One Durable Object per company counts them one at a time | "20 calls at once" |
| Queued work finishes after a cancellation | The queue consumer and the Workflow re-read the plan before writing | "cancelled while work is queued" |
| Someone other than an owner or admin buys | Role from D1, checked in the tool and again where the session is made | "refused to a member" |

The webhook has no signed-in user, so forced row-level security would hide the session record. Two `SECURITY DEFINER` functions are the only way past it: `billing.company_for_session` and `billing.company_for_subscription`. Each takes one Stripe ID and returns one company ID. `data-matrix` fails if another such function appears.

Secrets: `STRIPE_SECRET_KEY` (only a `sk_test_` key is accepted) and `STRIPE_WEBHOOK_SECRET`, set with `npx cf workers secrets update`, read only by `src/stripe.ts`.

## Who does what: roles and scopes

A scope limits the **app**; a role limits the **person**. Both must allow a call.

| Tools | Scope | Role |
| --- | --- | --- |
| reading sales, searching, viewing a draft and status | `stockroom:read` | member |
| recording orders, changing and submitting a draft, reports | `stockroom:write` | member |
| members, settings, playbook, policies, imports, report approval, audit log | write (read for the audit log) | admin |

`requireScopes` from the SDK checks only the token's scopes. The role check is ours, from D1, on every request.

## What a confirmation binds

`createRequestStateCodec` signs, expires and compares in constant time. It binds only what we give it: `[company, user, tool, arguments]`. The "once" is ours: each confirmation carries a random id the user's Durable Object accepts one time.

## What is still not covered

- **A client without elicitation** gets the token as text, so a model steered by injected text could send the second call itself. The client's own approval prompt is then the human check.
- **`add_to_draft` does not ask.** It records no sale, and the draft can be cleared.
- **The order form** sends the confirmation token back itself: the person's click on Record order is the yes. A client that shows forms may ask again.
- DNS rebinding on webhooks: a Worker can't connect to the address it checked.
- Dynamic client registration is open (redirects are limited to Claude, ChatGPT and localhost), and the sign-in routes have no limit of our own per IP address.
- Cloudflare's rate limit is counted per location, so it is a ceiling, not an exact count.
- Tool calls refused before they run (a missing scope, a bad input) are not in the audit log.
- If writing the outcome fails after a change, the log keeps only the `started` row, so who and when are known but not how it ended. A failed log of a read is lost.
- Webhook secrets are stored as given in the subscriber's Durable Object.

## Secrets and how to rotate each

| Secret | Rotate by | Effect |
| --- | --- | --- |
| `REQUEST_STATE_KEY` | `openssl rand -hex 32`, then `npx cf workers secrets update REQUEST_STATE_KEY` | confirmations in progress must be asked again |
| `BETTER_AUTH_SECRET` | `npx cf workers secrets update <NAME>`, then empty the `jwks` table in D1 (its keys are encrypted with it) | everyone signs in again |
| `GOOGLE_CLIENT_SECRET` | add a new secret in Google Cloud, `npx cf workers secrets update <NAME>`, delete the old one | none |
| `stockroom_app` database password | change it in Neon, then `npx cf hyperdrive update` for both configs (this also affects steps that share them) | brief errors in between |
| Database owner connection string | reset in Neon and update the local git-ignored file | the Worker never holds it |
| A webhook's secret | the client subscribes again with a new one | none |
