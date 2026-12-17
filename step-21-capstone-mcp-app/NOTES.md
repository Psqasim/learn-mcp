Live server: https://learn-mcp-step-21.psqasim2.workers.dev/mcp

# Step 21 notes: Stockroom Inventory

An inventory and purchasing app for small distributors and retailers. Staff ask in Claude or ChatGPT, and the stock table, reorder form, purchase-order card or dashboard appears. The client discovery, proposal and price are in [CLIENT.md](CLIENT.md). See also [ARCHITECTURE.md](ARCHITECTURE.md), [SECURITY.md](SECURITY.md), [TESTING.md](TESTING.md) and [OBSERVABILITY.md](OBSERVABILITY.md).

## Architecture

```mermaid
flowchart TB
  C[Claude or ChatGPT] -->|OAuth token, Streamable HTTP /mcp| W[Cloudflare Worker]
  W --> A[Better Auth: sign-in, companies, roles]
  A --> D1[(D1: sign-in data)]
  W --> T[Tenant module: company and role, once per request]
  T --> G[Guard: plan limit and audit log]
  G --> TO[Tools, resources, prompts]
  TO --> H[Hyperdrive] --> N[(Neon Postgres: row-level security by company)]
  TO --> KV[(KV: company settings)]
  T --> DO[Durable Objects: rate limit, used confirmations, usage count]
  TO --> UI[React widgets]
  UI --> C
  S[Stripe test mode] -->|signed webhook| W
```

Data model (3NF, schema `inventory`): categories, suppliers, products, stock movements, purchase orders and order lines. Stock on hand is the sum of movements and is never stored as a number.

## Core requirements

| Requirement | Where |
| --- | --- |
| Remote server, good tools | tools for stock, products, suppliers and purchase orders, with annotations and recoverable errors (`src/inventory-tools.ts`) |
| Sign-in, many companies | Better Auth with organizations; manager (admin) and staff (member) |
| Tenant isolation | row-level security forced on every business table, `org_id` in every query, cross-tenant tests |
| Business data | Neon, `db/migrations/` |
| Screens | stock table, reorder form, purchase-order card, dashboard, plan status |
| Safe against attack | [SECURITY.md](SECURITY.md) |
| Proven and observable | [TESTING.md](TESTING.md), [OBSERVABILITY.md](OBSERVABILITY.md) |
| Production | staging, release pipeline with approval, and rollback: see "Release" below |
| A price | below and in [CLIENT.md](CLIENT.md) |

## Extras I added

**1. Self-serve plans and billing.**
- Need: one product sold to many companies has to limit what each one uses and collect payment without me.
- Why something simpler isn't enough: invoicing by hand works for one client, but cannot stop a company at its limit or switch features on when it pays.
- Running cost: one Durable Object for the count, a few Neon tables, and Stripe's fee on real payments. Stripe is in test mode here.
- Honest limit: the shops I asked refused monthly fees. This extra is for companies that sign up on their own, not for a local shop that pays a setup fee.

**2. Resources and prompts.**
- Need: the same questions come back every week (what to check, how a supplier has behaved), and the catalog and supplier terms are reference text.
- Why something simpler isn't enough: without prompts each person has to remember what to ask; the resources give the catalog and terms without a tool call.
- Running cost: nothing beyond a database read.
- Fallback: ChatGPT shows tools only, so everything in the resources and prompts can also be reached through tools.

## Extras I left out

| Extra | Why this client doesn't need it |
| --- | --- |
| Company sign-in (SSO) | a small distributor has no identity provider of its own |
| Enterprise tier (own database) | no client asks for it; row-level security is enough |
| Search by meaning | suppliers' terms are short and can be read in full |
| Fast, slightly stale data | only company settings are cached; nothing else needs it |
| Skills | one weekly prompt covers the know-how |
| Draft over several messages | a draft purchase order is already saved in the database |
| Queues | there is no bulk import yet |
| Workflows | approval is one confirmed step, with no waiting job |
| Tasks | no tool runs long |
| Events | people ask when they want to know |
| Directory listing | the client connects by URL |

## Price

For a local client: PKR 10,000 setup once, then PKR 3,000 a month. For companies that sign up on their own: Free (50 units), Pro 29 USD (2,000 units) and Team 99 USD (10,000 units) a month. Looking at stock and recording movements work on every plan; purchase orders need Pro or Team.

Hosting is not in my price. For a local client, the client owns the Cloudflare and Neon accounts and pays them directly (Workers Paid from 5 USD a month, and Neon free for a small start, then 0.106 USD per CU-hour and 0.35 USD per GB a month); I deploy and maintain the server there. A client with much data pays for a bigger database in their own account, and a small one does not carry that cost. The plans above (Free, Pro, Team) are for companies that sign up on their own, on a server I host. Details and links are in [CLIENT.md](CLIENT.md). Neither number has been tested with a paying customer.

## What I would sell first

**Service:** a weekly reorder review. Each week the client gets a checked list of what is running low, grouped by supplier, with draft purchase orders ready for a manager to approve. The server in this repo is the platform it runs on.

**To whom:** a small distributor or wholesaler with several staff, many products and more than one supplier, where the owner is not always at the stockroom. Not a one-person shop: the shop owners I asked in my city said they already know their stock, and they would not pay a monthly fee.

**Price per result:** PKR 10,000 once for setup (loading their products and suppliers, adding their staff, showing them how to use it), then PKR 3,000 a month. The month buys the result: four checked weekly reorder reviews, the server kept running, faults fixed and new products or suppliers added. That is about PKR 750 for each review. If I miss a week, that week is taken off the bill. The first month is free so the client can stop before paying.

**What I took from the reading:** a tool is compared with other tools, but a finished result is compared with what the client pays a person to do it today, so I price the result and not the software. An hourly price would punish me for getting faster, so I do not charge by the hour. The first client is a pilot: I would time the weekly check by hand before the server and again with it, and use the hours saved as my proof. A client's data must never reach another client, which is why the tenant isolation tests run on every release.

## Setup for a new client

1. The client signs in once through the connector. This creates their company.
2. Find the company id in D1: `SELECT id, name FROM organization`.
3. Load their data. `npm run seed -- <orgId>` loads the demo stockroom. Real products and suppliers are loaded by SQL: there is no tool or import screen for it yet.
4. Invite staff with "invite <email> as a member".
5. Set the currency and the approval threshold in the company settings.
6. Run the five acceptance tests in [CLIENT.md](CLIENT.md) (a classmate passed all five on 17 December 2026).

To deploy the server itself, in the client's own accounts: create the D1 database, KV namespace, Neon project and Hyperdrive config; run `npm run migrate`; set the secrets in `.dev.vars.example` with `cf workers secrets update`; then `npm run deploy`.

## Release

The pipeline and the rollback are written in [RELEASE.md](RELEASE.md): check, staging, sign-off, approval, production (`.github/workflows/step-21-release.yml`). Version 0.21.0 went through it on 16 December 2026: the check and staging jobs passed (smoke test and staging isolation check included), I tried staging by hand (stock table, dashboard, a confirmed change, and a second company that saw no products), recorded the sign-off and approved production. Version 0.21.1 (fixes from a code review) went the same way, and the production smoke test passed afterwards. CI runs the architecture check, typecheck and tests on every push (`.github/workflows/step-21.yml`).

## Tests and evaluation

- Full run after the review fixes (version 0.21.1): 16 test files, 275 tests, all passed.
- The architecture check passes (9 rules).
- The 25-prompt eval set is in `evals/prompts.json`. By hand in claude.ai (16 December 2026): 25 of 25 passed. Results for each prompt are in [evals/manual-results.md](evals/manual-results.md). In ChatGPT, 22 of 25 passed (20, 21 and 22 not run: the orders they name had already been approved, received and cancelled in Claude). The automated run (`npm run evals`) has not been run.

## Tried by hand

In Claude: the stock table, reorder form, plan screen, dashboard and purchase-order list, an upgrade to Pro through Stripe test Checkout, and creating and approving draft orders (`claude.png`). In ChatGPT: the stock table, dashboard and reorder form (`chatgpt.png`).

On staging, a second account (a different company) asked for the stock and saw 0 products (`tenant-isolation.png`).

## Known limits and fallbacks

- No tool adds or edits products or suppliers, and there is no import. Someone with database access loads them.
- The server does not send an order to the supplier. "Approved" means a manager said yes.
- What a tool returns appears in the chat, so the AI provider sees that text. The rest of the database stays on the server. No customer names or credit records are stored.
- Adding a custom connector may need a paid Claude or ChatGPT plan.
- Staff can record any stock movement, including an adjustment, and can receive an approved order without a second confirmation. Both are in the audit log but not blocked.
- Stripe is in test mode. Local clients would be invoiced by bank transfer.
- A client without elicitation confirms with a second call.

## Demo script (three minutes)

1. (0:00) The problem: the owner can't see what is running low without asking someone.
2. (0:20) "What do we have in stock?" The table with low items.
3. (0:50) "What should we reorder?" The reorder form; create a draft order.
4. (1:30) "Approve that order." The confirmation, then the order card.
5. (2:00) "How is the stockroom doing?" The dashboard.
6. (2:30) Roles and isolation: staff can't approve; another company sees nothing of this.
7. (2:50) Price and what is not included.

## Videos

- Demo video (up to three minutes): (link goes here)
- Project defence (up to ten minutes): (link goes here)

## Reflection

- I learned to ask people before building: the shop owners I asked did not have the problem I had imagined.
- The hard part was hearing "we don't need it" again and again; I kept asking, wrote down exactly what they said and changed who the product is for.
- Next I will study Digi Khata and Odoo properly and talk to a distributor with staff before I add any feature.
