# Step 07: Multi-tenancy, my notes

**Live MCP URL:** https://learn-mcp-step-07.psqasim.workers.dev/mcp

**Done when:** one deployed server serves two companies on two tiers (company A in the shared database, company B in its own dedicated database), every request gets its company only from the verified token with membership and role checked again in D1, and the cross-tenant suite (222 tests on the real Neon test branch) and the live tests in Claude and ChatGPT show that neither company can see, change or learn of the other's data.

The design decision (pool, bridge or silo, and why) is in [TENANCY.md](TENANCY.md), with the full table of cross-tenant attempts and their results.

## What the server does now

**One tenant context per request (`src/tenant.ts`).** `index.ts` verifies the token, then `resolveTenant` builds `{ orgId, userId, role, tier, requestId }`:

- `orgId` comes only from the token's company claim, and `userId` from its `sub`;
- `role` and `tier` come from one D1 query, run on every request: `member LEFT JOIN tenant`. No member row means no context, and `/mcp` answers 403. No `tenant` row means the `shared` tier;
- `requestId` is a new UUID for every request.

The context reaches the tools through `withTenant` and `tenantFromContext`, which refuses to build a server if any field is missing. The same module has helpers for later steps:

- `tenantKey(ctx, ...parts)` builds `org:<orgId>:<parts>`;
- `tenantObjectName(ctx)` builds `org:<orgId>:user:<userId>`;
- `tenantEnvelope(ctx)` builds `{ orgId, userId, requestId }`.

**The tenant router (`src/db.ts`).** `forTenant(tenant, work)` picks the database by tier:

- `shared` goes to the binding `HYPERDRIVE` (database `neondb`);
- `enterprise` goes to `HYPERDRIVE_ENTERPRISE` (database `stockroom_enterprise`).

The `switch` has no default, so a new tier without a database is a type error. Both databases get the same `BEGIN`, `set_config('app.tenant_id', $1, true)` and `COMMIT`, so row-level security works in both. Tools pass the tenant context and never see the tier.

**Strict input schemas.** Every tool's input schema is `.strict()`. A call with an extra argument (`org_id`, `orgId`, `userId`) is refused, not quietly ignored.

**Five new tools:**

| Tool | What it does | Who | Annotations |
| --- | --- | --- | --- |
| `list_my_companies` | The caller's companies (name, role, and which one this connection uses), from D1. No company ids in the answer. Says to reconnect to switch | everyone | read-only |
| `get_company_settings` | `currency`, `fiscalYearStart` and `salesThreshold` from `sales.company_settings`, or the defaults (PKR, 7, 0.00) if the company has no row. Cached in KV under `org:<orgId>:settings` for 60 seconds. A cached value is checked against the schema before it is used, and a bad one counts as a miss. The answer says whether it came from the cache or the database | everyone | read-only |
| `update_company_settings` | Changes one or more of the three settings (upsert), records who changed them, and deletes the KV copy | admins | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true` |
| `invite_member` | Creates a pending invitation in D1 for an email and a role (member or admin), valid 7 days, and returns the link `/invite/<id>`. It sends no email and doesn't repeat the address back. Refuses an address that is already a member or already has an open invitation. The open-invitation check and the insert are one SQL statement, so two admins at the same moment can't create two | admins | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false` |
| `remove_member` | Removes a member found by the `userRef` from `list_company_members` (8 to 64 characters, exactly one match), with the delete scoped to the caller's company. Refuses removing yourself, so a company always keeps an admin | admins | `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true` |

A member calling an admin tool gets "Permission denied (403)…". The six Step 06 tools are unchanged in what they return.

**Two new pages:**

- **`/select-company`, the company picker.** `postLogin.shouldRedirect` calls `needsCompanyPick` (`src/company-pick.ts`):
  - a user with one company is never asked;
  - a user with more than one company is asked on every new sign-in;
  - on the way back from the picker (`isContinuation`), a company the user belongs to is accepted, so it doesn't loop.

  The page checks Better Auth's signed query before it shows anything, then lists only the signed-in user's companies. A button calls Better Auth's `organization/set-active` (which checks membership again), then `oauth2/continue`.
- **`/invite/<uuid>`, the invitation page.** It needs a Google sign-in. `judgeInvitation` (`src/invitations.ts`) shows the company and role only when:
  - the invitation is pending and not expired;
  - the signed-in Google email is verified;
  - that email matches the invited one (any letter case).

  Anyone else sees "This invitation is for a different account" with no company name. The email is checked before the invitation's state, so the wrong account can't even tell whether it was used or has expired. **Join** calls Better Auth's `organization/accept-invitation`. Any other path under `/invite/` is a 404.

The consent page now says the app can also change settings and invite or remove members (if you are an admin), and can't change or delete existing sales data.

## Resources (all new for this step)

| What | Where |
| --- | --- |
| Worker | `learn-mcp-step-07` (live version `7ca9d1d4`, after the review fixes; the screenshots were taken on `de0f76aa`) |
| Sign-in data | D1 `learn-mcp-step-07-auth`. Migrations: `0001_better_auth.sql`, plus `0002_tenant.sql`, which adds the `tenant (org_id, tier)` table |
| Settings cache | KV `learn-mcp-step-07-settings`, binding `SETTINGS` |
| Business data | Neon branch `step-07` (made from `step-06`), with two databases: `neondb` (shared) and `stockroom_enterprise` (dedicated). A child branch `step-07-test` is for the tests. There is no dev branch, because the free plan's limit is 10 branches; local work uses `step-07` |
| Connections | Hyperdrive `learn-mcp-step-07-db` (binding `HYPERDRIVE`, to `neondb`) and `learn-mcp-step-07-enterprise-db` (binding `HYPERDRIVE_ENTERPRISE`, to `stockroom_enterprise`). Both use user `stockroom_app`, the direct host, and caching disabled |
| Neon migrations | `db/migrations/0001` to `0009`. `0009_company_settings.sql` adds `sales.company_settings` with forced RLS and one policy. The connector gets `SELECT`, `INSERT` and `UPDATE` on it, but not `DELETE` |

`npm run migrate:step07` applies the migrations to **both** databases on the branch (`scripts/migrate.mjs` walks every tenant database).

`seed-mine.mjs` has a new `--enterprise` flag, which seeds a company into the dedicated database.

Secrets: `BETTER_AUTH_SECRET` (new for this step), `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Owner connection strings are only in git-ignored env files.

To make a company enterprise (an operator's job, not a tool), I added a row to the remote D1 `tenant` table and seeded the company in `stockroom_enterprise`.

## Tests

`npm test`: **222 tests in 14 files, all passing** (also in a clean copy with `npm ci`). They run in the Workers runtime against the real Neon `step-07-test` branch (both databases), as `stockroom_app`.

The global setup resets and migrates **both** databases, and refuses to run if the test host matches `.dev.vars` or `.dev.vars.step07`, or if the enterprise URL names the shared database. It seeds:

- the shared database: `org-a`, `org-b` (with "Zeta Only-B Store") and `org-writer`;
- the dedicated database: `org-ent` (with "Enterprise Only Retail" and order SO-ENT-1), plus a **decoy** company `org-decoy`. Without it, an empty database would make the RLS tests pass for the wrong reason.

`vitest.config.ts` runs one file at a time (`fileParallelism: false`). See "Problems I hit".

| File | What it shows |
| --- | --- |
| `tenancy/tenant-context.test.ts` | Shared and enterprise tier from D1, and a new request id each time. A claim for a company you don't belong to gets no context. A removed member gets no context on the next request. A demoted admin is refused the admin tool on the next call. Every tool's schema has `additionalProperties: false`, and `org_id`, `orgId` or `userId` arguments are refused. `tenantKey`, `tenantObjectName` and the envelope |
| `tenancy/router.test.ts` | The shared tier reaches `neondb` and the enterprise tier reaches `stockroom_enterprise`, both as `stockroom_app`. The company setting is inside the transaction, and without it there are 0 rows. Both databases have the same `sales` and `staging` tables, with RLS enabled and forced on every one |
| `tenancy/cross-tenant.test.ts` | The cross-tenant suite, across both databases (see the table in TENANCY.md). Checked as the owner, no row of the enterprise company is in the shared database, and the reverse. No tool answer for A or B names the enterprise customer, and the enterprise company never sees B's. A guessed name gives the same text as a made-up one. With the `WHERE` removed, each database shows only the caller's rows, not the decoy's. `WITH CHECK` refuses a decoy row (42501). A company sent to the wrong database sees 0 rows. A KV value under another company's key is never served |
| `tenancy/company-tools.test.ts` | Settings: defaults, then the cache, and the key `org:<orgId>:settings`. A member gets 403. An admin's change is saved and clears the cache. A damaged cache value is ignored. Bad input is refused. Under RLS, B can't read or update A's row, and an insert for A is refused. The connector can't delete. An enterprise company's settings go to its own database only. `list_my_companies`, `invite_member` (403, a pending row for the caller's company, no `@` in the text, duplicates and existing members refused, and two invitations sent at the same moment create only one) and `remove_member` (403, not yourself, not another company's member, and refused on the next request after removal) |
| `tenancy/pages.test.ts` | Seven `needsCompanyPick` cases. `judgeInvitation` for the invitee, a stranger (no company name, and no hint whether the invitation is used or expired), not signed in, unverified, expired, used, missing and already a member. The page escapes the company name. The routes: an invitation with no session asks for sign-in, bad `/invite/` paths are 404, and the picker without a signed query offers no company |
| `data-matrix.test.ts`, `query-check.test.ts`, `connector-role.test.ts` | Step 06's RLS checks, now passing the tier |
| `orders.test.ts`, `create-order.test.ts`, `sales.test.ts`, `isolation.test.ts` | Step 06's tool checks |
| `auth.test.ts` | Sign-in and the consent page (now naming settings and members), plus `resolveTenant` |
| `cimd-fetch.test.ts` | Step 04's client metadata fetch limits |

`npm run typecheck` is clean.

## Tested live

Two Google accounts:

- **Company A** (my account, in Claude) is on the shared tier;
- **Company B** (a test account, in ChatGPT) was made enterprise with a D1 `tenant` row and seeded in `stockroom_enterprise`.

| Screenshot | What it shows |
| --- | --- |
| `claude-tools.png` | The 12 tools in Claude: 8 read-only and 4 write or delete, from the annotations |
| `chatgpt-connected.png` | The connector added in ChatGPT |
| `chatgpt-create-order.png`, `chatgpt-settings-aed.png` | B recorded order SO-20261205-988E8A70 (2 Sugar 1kg, 320.00) and set its currency to AED |
| `chatgpt.png` | B now has **149** orders |
| `claude-list-companies.png`, `claude.png`, `claude-settings-pkr.png` | A belongs to one company, still has **148** orders (447,870), and its currency is the default **PKR**. B's order and B's setting never reached A |
| `claude-refused.png` | Asked to call `list_orders` with B's company id as `org_id`, Claude declined, because the tool's schema has no such argument and refuses extra ones. That refusal came from the model reading the schema; the server's own refusal is shown by `tenant-context.test.ts` |
| `claude-invite.png`, `invite.png` | A invited B's address as a member. B opened the link, signed in and joined |
| `picker.png` | After B reconnected ChatGPT: "Which company should this app work in?" with two companies, one as member and one as admin. I chose member |
| `chatgpt-403.png` | B, now working in A's company as a member, asked to change the currency: "Permission denied… member role, not admin. No company settings were changed." |
| `claude-members.png`, `claude-remove.png` | A listed the members and removed B |
| `chatgpt-removed.png` | B's very next request: "Access denied… no longer a member of this company" |
| `hyperdrive.png` | `learn-mcp-step-07-db` metrics: 12 queries, 0 errors, 0 cache hits, 6 transactions |

**Which database each company is in.** Checked as the owner, on `step-07`:

- `neondb` has only company A's orders (148);
- `stockroom_enterprise` has only company B's (149).

## Problems I hit

- **The tests wouldn't start: "no local hyperdrive connection string".** The second Hyperdrive binding (`HYPERDRIVE_ENTERPRISE`) had no test value. I added it to `vitest.config.ts`, pointing at the test branch's dedicated database.
- **Then `ERR_RUNTIME_FAILURE`.** The step was created on 2026-12-05, but the pinned wrangler 4.169.1 ships a workerd that supports compatibility dates up to 2026-12-04 only. I set `compatibility_date` to `2026-12-04`, with a comment in `wrangler.jsonc`.
- **Old tests broke when `forTenant` changed.** It now takes the tenant context instead of a company id string. The typecheck found every old call (in `data-matrix`, `create-order` and `connector-role`), and I passed the shared tier there.
- **Connections dropped when all test files ran at once.** "Connection terminated unexpectedly" failed 1 test, then 3, each time a different one. Both test databases share one small free-plan compute, and every tool call opens its own connection. Running one file at a time, all 220 passed, so `vitest.config.ts` now sets `fileParallelism: false`. Slower (about 5 minutes) but reliable.
- **My first live run of the picker didn't show the picker.** I joined A's company but didn't reconnect ChatGPT, so B's old token still spoke for B's own company. "Change currency to USD" changed B's own currency, and removing B from A's company didn't affect that connection. That is correct ("one token, one company"), but it didn't test the picker, so I redid that part: reconnect, pick, 403, remove, refused.

## Second-AI review

I gave ChatGPT a zip of the code, tests, migrations and these notes (no env files, no screenshots). It found no cross-company access and graded the step 9.0/10. I checked each finding against the code and fixed three:

- **Duplicate invitations in a race.** The "no open invitation" check and the insert were two queries, so two admins inviting the same address at the same moment could both pass the check. Now they are one `INSERT … SELECT … WHERE NOT EXISTS` statement, with a test that sends both at once.
- **The invitation page told the wrong account a little.** It showed "used" or "expired" before checking the email. Now the email is checked first.
- **The dedicated database's RLS test looked only at `sales`.** It now checks the `staging` tables too, and that both databases have the same tables.

Not fixed, on purpose: the currency is checked as three capital letters, not against the real ISO 4217 list. And there is no automated test that sends a real Better Auth token through `/mcp`; the tests build the tenant context directly, and that full path is shown by the live screenshots. It flagged the screenshots as missing only because I left them out of the zip.

## Known gaps

- **The currency check is only the shape** (three capital letters), so a typo such as `PXR` is accepted.
- **No automated test runs a real signed token through `/mcp`.** The tests inject the tenant context. Token checks (no token, garbage, forged) and `resolveTenant` are tested separately, and the full path was checked live.

- **Single sign-on isn't built.** TENANCY.md describes how Better Auth's SSO plugin would link a company's own identity provider.
- **Invitations are accepted by email match only.** The server sends no email. It trusts Google's verified email on the sign-in.
- **The picker shows company names and roles only.** Every new company is called "Personal workspace" and there is no rename tool, so two companies are told apart only by the role.
- **One company per token.** Switching means disconnecting and reconnecting.
- **The enterprise database shares compute** with the shared one (same Neon branch). The data is separate, the load isn't.
- **One enterprise database.** Another enterprise company needs a new database, Hyperdrive config, binding, a line in `databaseFor` and a deploy.
- **Making a company enterprise is manual.** A D1 row plus copying its data. There is no tool or script that moves a real company's existing rows.
- **Settings can be up to a minute stale in other locations** after a change (the KV copy lives 60 seconds).
- **No server-side confirmation** for `remove_member` or `update_company_settings`. Claude and ChatGPT asked because of their own per-tool settings. Elicitation comes in Step 16.
- **Removing a member doesn't revoke their token.** It doesn't need to, because membership is checked on every request, so the next call is refused.
- **The tests are slow** (about 5 minutes) because they run one file at a time.

## Practice questions

Practice: 1 D, 2 B, 3 B, 4 A, 5 B, 6 D, 7 C, 8 A, 9 B, 10 C. **Score 8/10.**

- **3 (I chose B, right is A).** A shorter expiry only makes the leak shorter; the key itself must carry the company (`org:<orgId>:settings`, from `tenantKey`). To read again: [18.12 What can still leak after the token is checked?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/)
- **4 (I chose A, right is C).** Even with a membership check, a `switch_company` tool still takes the company from tool input. The company comes from the token chosen at connect time, so the user reconnects, which is exactly how this step's picker works. To read again: [18.10 Which company is this request for?](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/)

## Reflection

**What I learned.** Multi-tenancy is not just adding `org_id` to every query. The company has to come from one trusted place (the verified token), membership and role have to be checked again on every request, and the database has to refuse on its own (forced RLS) when the code makes a mistake. I also learned the three isolation models (pool, bridge, silo) and why a real product mixes them: shared tables for most companies, a separate database for the one that pays for it. Keeping RLS on inside the dedicated database too means a routing mistake still shows nothing.

**What was hard and how I got past it.** The tests failed in a different place each time ("Connection terminated unexpectedly"). I stopped after two failures, ran the files one at a time, saw that all passed, and understood that the free Neon compute couldn't take so many connections at once. The other hard part was the company picker: my first live test didn't show it, because I hadn't reconnected ChatGPT, so the old token still spoke for the old company. Redoing it step by step taught me that one token means one company. Planting a decoy company in the enterprise database also showed me that a test can pass for the wrong reason if the database is empty.

**What I will learn next on my own.** Single sign-on with Better Auth's SSO plugin, so a client's staff can sign in through their own identity provider, and how to give an enterprise company its own Neon project and compute, so isolation covers load and not just data.
