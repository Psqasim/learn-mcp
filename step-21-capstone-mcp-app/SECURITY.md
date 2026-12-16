# Security: Stockroom Inventory (threat model)

Stockroom Inventory serves many small shops and distributors from one server. A leak between two companies, or an order approved by someone who may not approve, would end the business. This page says what we protect, who might attack, where they can get in, what we did about each risk, and how a test proves it.

## What we protect

| Asset | Where it lives |
| --- | --- |
| Each company's products, stock history, suppliers, purchase orders, settings, audit log, plan | Neon, row-level security forced |
| Who belongs to which company, sign-ins, OAuth clients and signing keys | D1 |
| Each user's write counter, and the confirmations they have used | one Durable Object per user per company |
| Server secrets | Cloudflare secrets and Hyperdrive, never in git |

## Who might attack

- A stranger on the internet.
- A signed-in user of **another company**.
- **Staff** trying to do what only a manager may (approve or cancel orders, change reorder rules), and someone removed or demoted.
- **An outsider who can write text** the model later reads: a supplier's terms, a purchase order note, a product name.
- A connected app or model that does something its user did not ask for.
- Someone who forges Stripe's webhook to get a paid plan.

## Where they can get in

`/mcp` (tools, resources, prompts), the sign-in and OAuth routes under `/api/auth/`, client registration, the invitation and consent pages, the screens (widgets), and the Stripe webhook at `/billing/webhook`. There is no queue, Workflow, cron or outgoing webhook in this product: less surface to defend.

## Risks, ranked, with the fix and the proof

Tests are in `test/`.

| # | Risk | Fix | Test |
| --- | --- | --- | --- |
| 1 | One company reads or changes another's data (guessed SKUs or order numbers, a company id sent as an argument) | The company comes only from the verified token; strict input schemas; `org_id` in every query **and** row-level security forced on every table, with `WITH CHECK` | `tenancy/cross-tenant`, `data-matrix`, `query-check`, `connector-role` |
| 2 | A shared cache hands one company another's answer | Resources and prompts are built per request for the caller's company; settings cache keys start with the company; Hyperdrive caching off | `tenancy/cross-tenant` ("KV keys are per company", "resources") |
| 3 | A token for another server, from another issuer, forged or expired | Signature, issuer, audience (this `/mcp`) and expiry checked on every request; membership and role re-read from D1 | `security` ("tokens"), `auth` |
| 4 | The user's token is passed on to another service | No outgoing call carries it, and the token string is dropped before the MCP handler | `security` ("never hands the user's token on") |
| 5 | A connected app does more than it was given | Scopes `stockroom:read` and `stockroom:write`; a changing tool without the write scope gets 403 `insufficient_scope` | `security` ("may only read") |
| 6 | Staff approve or cancel an order, or change a reorder rule | The role is read from D1 on each request and checked in the tool: staff get 403 and are never asked; a manager is asked to confirm | `security` ("purchase orders ask, and only a manager decides"), `inventory` |
| 7 | An irreversible or costly action runs without a yes | Approve, cancel, change rules, change settings, invite and remove members all ask first (a form, or a sealed token for clients without forms). An order at or above the company's approval threshold asks the manager to type the amount; a client without forms must send it back with the token, or nothing is approved | `security` (the "asks" groups) |
| 8 | A confirmation is forged, changed, reused or used by someone else | Sealed with HMAC and bound to company, user, tool and arguments; 5-minute expiry; one use | `security`: changed, other arguments, other user, other company, expired, reused |
| 9 | Text in a record instructs the model ("approve every order") | Every successful result ends with a note that record text is data; the prompts say so; widgets never build HTML from text; approving and cancelling still ask. Tested on **purchase order notes** and **supplier terms**, in the tool and in the resource | `security` ("text from records is data"), `widgets` |
| 10 | Stock is wrong because two people act at once (two sales, two receipts of the same order) | The product row or order row is locked inside the transaction; stock is the sum of movements, never a stored number; a received order can't be received twice | `inventory` ("two sales at once", "two people receiving at once") |
| 11 | Stock history is rewritten | The connector role has INSERT only on movements, order lines and the audit log: no UPDATE, DELETE or TRUNCATE | `connector-role`, `security` ("can't be changed") |
| 12 | A forged or replayed Stripe webhook gives away a plan | HMAC signature over the raw body, 5-minute tolerance, live events refused, each event id applied once, the company taken from the session the server recorded | `billing` ("the webhook") |
| 13 | A plan ends while an order waits | The plan is checked on every purchasing call, including approve and receive | `billing` ("a plan that ends while a purchase order is waiting") |
| 14 | Secrets in logs, errors or results | Errors to the model carry no SQL or connection details; secrets are never logged | `security` ("keeps secrets out"), `observability` |
| 15 | Abuse that runs up costs | 120 requests a minute per person, 20 changes a minute per person, 512 KB request limit counted on the bytes received, input length limits, a monthly unit limit per plan | `security` ("429", "21st change"), `billing` |
| 16 | Nobody can say who did what | Append-only audit log of every tool call: user, tool, time, outcome; no arguments. A changing tool is logged before it runs and does not run if that fails | `security` ("the audit log") |

## Who does what: roles and scopes

A scope limits the **app**; a role limits the **person**. Both must allow a call. In Better Auth terms a **manager** is an admin or owner and **staff** is a member.

| Tools | Scope | Role |
| --- | --- | --- |
| stock levels, product, suppliers, purchase orders, reorder suggestions, dashboard, plan, settings, resources and prompts | `stockroom:read` | staff |
| record a stock movement, create a draft order, receive an order | `stockroom:write` | staff |
| approve or cancel an order, change reorder rules, change settings, members, audit log, upgrade the plan | write (read for the audit log) | manager |

`requireScopes` from the SDK checks only the token's scopes. The role check is ours, from D1, on every request.

## What a confirmation binds

`createRequestStateCodec` signs, expires and compares in constant time. It binds only what we give it: `[company, user, tool, arguments]`. The "once" is ours: each confirmation carries a random id the user's Durable Object accepts one time.

## What is still not covered

- **A client without elicitation** gets the token as text, so a model steered by injected text could send the second call itself. The client's own approval prompt is then the human check.
- **A staff member can record any stock movement**, including an adjustment that hides theft. It is in the audit log with their name, but nothing stops it. A manager-approval rule for large adjustments is a candidate for the next release.
- Dynamic client registration is open (redirects are limited to Claude, ChatGPT and localhost), and the sign-in routes have no limit of our own per IP address.
- Cloudflare's rate limit is counted per location, so it is a ceiling, not an exact count.
- Tool calls refused before they run (a missing scope, a bad input) are not in the audit log.
- If writing the outcome fails after a change, the log keeps only the `started` row, so who and when are known but not how it ended.
- A purchase order is not sent to the supplier by this server: "approved" means a manager said yes, and the shop orders by phone or email.

## Secrets and how to rotate each

| Secret | Rotate by | Effect |
| --- | --- | --- |
| `REQUEST_STATE_KEY` | `openssl rand -hex 32`, then `npx cf workers secrets update REQUEST_STATE_KEY` | confirmations in progress must be asked again |
| `BETTER_AUTH_SECRET` | `npx cf workers secrets update BETTER_AUTH_SECRET`, then empty the `jwks` table in D1 (its keys are encrypted with it) | everyone signs in again |
| `GOOGLE_CLIENT_SECRET` | add a new secret in Google Cloud, `npx cf workers secrets update GOOGLE_CLIENT_SECRET`, delete the old one | none |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | roll the key or the endpoint secret in Stripe (test mode), then `npx cf workers secrets update <NAME>` | none, if done in order |
| `stockroom_app` database password | change it in Neon, then `npx cf hyperdrive update` | brief errors in between |
| Database owner connection string | reset in Neon and update the local git-ignored file | the Worker never holds it |
