# Tenancy decision record: Stockroom sales server (Step 07)

**Status:** decided and built in Step 07. Test results are at the end.

## The problem

One deployment (`learn-mcp-step-07`) must serve many companies (tenants):

- many small distributors on a shared plan;
- one large retailer that requires its data in a separate database and will audit that.

No company may ever see, change or learn of another's data. One leak ends Stockroom's business.

## The three isolation models

| | **Pool**: shared tables, a `org_id` on every row, row-level security | **Bridge**: one schema per company in one database | **Silo**: one database (or Neon project) per company |
| --- | --- | --- | --- |
| **Isolation** | Logical. Postgres enforces it per row (forced RLS, `USING` and `WITH CHECK`), and every query also filters on `org_id`. A bug in a policy or a role with `BYPASSRLS` crosses it | Stronger: tables are separate, and the boundary is the `search_path` or schema-qualified names. A query run in the wrong schema still crosses it, and RLS doesn't help between schemas | Strongest: different databases, so different connection strings. A query can only reach another company's data through the wrong connection |
| **Cost** | Lowest: one database and one Hyperdrive config for every company | Low: one database, but catalog size grows with every company | Highest: a database, a Hyperdrive config and an owner credential per company. On Neon a compute can be shared per branch, but each database still needs its own setup |
| **Migrations** | Run once | Run once **per schema**, so N times, and a failure halfway leaves companies on different versions | Run once **per database**, so N times. Needs a script that walks every tenant database (we have one: `npm run migrate:step07`) |
| **Noisy neighbour** | One company's heavy queries slow everyone in the database. Limits per company are the only defence | Same database, so the same problem | One company's load stays in its own database (on Neon, fully only with its own compute or project) |
| **Backups and restore** | One backup for all. Restoring one company means filtering its rows out of a whole restore | Can dump one schema | Back up and restore one company on its own. Deleting a company drops its database |
| **Compliance** | Hard to promise "your data is in its own database" | Same database, so usually not enough for a contract that asks for separation | Meets "a separate database" contracts. Data residency is possible with a separate Neon project in another region |
| **Fits** | Many small companies | Few mid-size companies, where per-schema tooling exists | A few large or regulated companies who pay for it |

## Decision

1. **Pool for most companies.** Shared-tier companies use the `neondb` database, reached through the Hyperdrive config `learn-mcp-step-07-db`. Isolation comes from forced row-level security on every business table (Step 06), with the company set for one transaction only by `set_config('app.tenant_id', $1, true)`. Every query still filters on `org_id = $1`.
2. **Silo for the enterprise tier.** The enterprise company uses its own database, `stockroom_enterprise`, reached through its own Hyperdrive config, `learn-mcp-step-07-enterprise-db`. It is a separate database on the same Neon branch, so it has its own tables, its own data and its own connection string. It still runs the same migrations, so RLS, `org_id` and the connector role are in force there too: if the router ever sent a shared-tier company to it, RLS would still show that company nothing.
3. **No bridge.** It costs as much migration work as a silo (once per schema), without giving the retailer a separate database.
4. **One schema everywhere.** `npm run migrate:step07` applies the same numbered migrations to every tenant database, so the tools work the same on both tiers and never need to know which one they use.

**Trade-offs we accept:**

- The enterprise database shares the `step-07` branch's compute with the shared database. That is isolation of data, not of load: a true noisy-neighbour wall would be a separate Neon project with its own compute, which the free plan and this bootcamp don't need yet.
- Each new enterprise company needs a new database, Hyperdrive config, Wrangler binding and deploy. That is fine for "one or a few" companies, but not for hundreds.

## Where the tenant comes from

- **The company (`orgId`)** comes only from the verified access token's company claim, which Better Auth sets when the user connects (and picks a company, if they have more than one). A token speaks for one company for its whole life. To work in another company, the user reconnects.
- **Membership and role** are read from D1's `member` table **on every request**, so a removed member is refused, and a demoted admin loses admin tools, on the very next call, without waiting for the token to expire.
- **The tier** (`shared` or `enterprise`) comes from a `tenant` table in D1, read in the same request. A company with no row is `shared`.
- **No tool, resource or prompt takes a company id or user id as input.** Tool input schemas are strict, so an extra `org_id` argument is refused.

## Every place that touches company data, and how it gets the tenant context

| Place | What it touches | How it gets the company |
| --- | --- | --- |
| `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary` | Neon business tables (read) | The tenant context, through `forTenant(ctx, …)`, which picks the database by tier and sets the company for one transaction |
| `create_order` | `sales.orders`, `sales.order_items` (insert) | The same; `WITH CHECK` refuses a row for another company |
| `list_company_members` | D1 `member` and `user` (read) | The tenant context's `orgId`; admin only |
| `list_my_companies` (new) | D1 `member` and `organization` (read) | The token's user id: it lists only the caller's own memberships |
| `get_company_settings` (new) | Neon `sales.company_settings` (RLS), cached in KV | The tenant context; KV key `org:<orgId>:settings` from `tenantKey(ctx, "settings")` |
| `update_company_settings` (new) | Same, write | The tenant context; admin only; clears the KV key |
| `invite_member`, `remove_member` (new) | D1 `invitation` and `member` | The tenant context's `orgId`; admin only; written to Better Auth's own `invitation` and `member` tables in D1, every query scoped to that company |
| Invitation page `/invite/<id>` (new) | D1 `invitation`, `member` | The signed-in browser session's user; the invitation's company. Accepted only when the session's verified email equals the invited email |
| Company picker `/select-company` (new) | D1 `member`, the session's active company | The signed-in session's user; only companies they belong to are offered |
| KV | Per-company settings cache | Keys always built by `tenantKey(ctx, …)`, which starts with `org:<orgId>:` |
| Logs | Error messages only | No rows, no SQL text with values, no connection strings, no emails are logged. Later steps add `orgId` and `requestId` from the tenant context |
| Resources and prompts | None in this server | No resources or prompts are registered (the notes example ended in Step 04). If one is added, it gets the same tenant context |
| Later steps | Durable Objects, queue messages, Workflow runs, tasks, events | `tenantObjectName(ctx)` names objects `org:<orgId>:user:<userId>`; every message carries a `TenantEnvelope { orgId, userId, requestId }` that the handler re-checks |

## A company's life

- **Create:** a new user's first sign-in creates a "Personal workspace" company with the user as admin, on the shared tier.
- **Make enterprise:** an operator adds a row to D1 `tenant` (`org_id`, `tier = 'enterprise'`; D1 migration `0002_tenant.sql`) and copies the company's data into the dedicated database. This is not a tool: moving a company between databases is an operator's job, not the model's.
- **Invite:** an admin calls `invite_member` with an email and a role. The server sends no email, so the admin passes the invitation link on. Only a signed-in user whose verified Google email matches the invitation can accept it.
- **Switch:** `list_my_companies` lists the user's companies and tells them to reconnect. The picker at sign-in chooses the company the new token speaks for.
- **Remove:** an admin calls `remove_member`. The member's next call is refused, because membership is checked on every request.
- **Close:** out of scope for this step. It would remove every membership, then delete the company's rows (shared tier) or drop its database (silo).

## Single sign-on: not built in this step

Better Auth's SSO plugin can link a company's own OIDC (or SAML) identity provider to its organization, so staff who sign in through it land in that company as members. It differs from this server's Google sign-in, where the company comes from the user's memberships rather than from the identity provider. A person in two companies would still pick one at connect time. It needs a real OIDC provider to test, so it was left out of this step on purpose.

## Known limits

- **Invitations are accepted by email match only.** The server sends no email and doesn't prove that the invitee owns the address beyond Google's verified email on their sign-in.
- **One company per token.** Switching means reconnecting.
- **The enterprise tier shares compute** with the shared tier (same Neon branch).

## Test results

Run on 2026-12-05 against the real Neon `step-07-test` branch, never a fake: both tenant databases, as the connector role `stockroom_app`, one test file at a time. **14 files, 222 tests, all passing.** The Step 06 suites (data matrix, query check, connector role, orders, auth) still pass unchanged in what they check.

The test companies:

- **Shared database (`neondb`):** org-a, org-b (with its own customer "Zeta Only-B Store") and org-writer.
- **Dedicated database (`stockroom_enterprise`):** org-ent (with its own customer "Enterprise Only Retail"), plus **org-decoy**. The decoy is planted on purpose: in production only one company lives there, and without a second one a test couldn't tell working row-level security from an empty database.

Every attempt below was made as one company against another, and every one failed:

| Attempt | Result | Test file |
| --- | --- | --- |
| Rows of the enterprise company stored in the shared database, or rows of a shared company in the dedicated one (checked as the owner, past RLS) | None, in any business table | `test/tenancy/cross-tenant.test.ts` |
| Company A or B reading the enterprise company's customer or order through any of five tools | Never appears | same |
| Guessing the enterprise customer's exact name in `list_orders` | No orders, in the same words as a name that doesn't exist | same |
| Recording an order for the enterprise customer | Refused | same |
| A raw query for order `SO-ENT-1` as company A | No rows | same |
| The enterprise company reading company B's customer or order | Never appears | same |
| Queries with the `WHERE org_id` filter removed, in both databases | Only the caller's own rows; in the dedicated database, not the decoy's | same |
| Writing a row for another company in the dedicated database, with that company's real customer id | Refused by `WITH CHECK` (42501) | same |
| A company sent to the wrong database by mistake | Sees no rows at all, both ways | same, and `test/tenancy/router.test.ts` |
| Another company's KV key | Never read: keys come only from `tenantKey` | `cross-tenant.test.ts`, `company-tools.test.ts` |
| A token claim for a company the user doesn't belong to (switching without being a member) | No tenant context, so `/mcp` answers 403 | `test/tenancy/tenant-context.test.ts` |
| A removed member's next request | No tenant context (403) | `tenant-context.test.ts`, `company-tools.test.ts` |
| A demoted admin calling an admin tool | Refused (403) on the next call | `tenant-context.test.ts` |
| A tool call with an extra `org_id`, `orgId` or `userId` argument | Refused: every input schema is strict | `tenant-context.test.ts` |
| Reading or changing another company's settings row | Invisible (0 rows updated); an insert for it is refused (42501) | `company-tools.test.ts` |
| Removing a member of another company with their exact reference | "No member of your company has that reference" | `company-tools.test.ts` |
| An invitation link opened by the wrong account | Shows neither the company nor the role, nor whether it is used or expired | `test/tenancy/pages.test.ts` |

**A problem we hit:** with every test file running at once, the Neon free plan's compute dropped connections ("Connection terminated unexpectedly"), and two or three tests failed on a different test each time. Run one file at a time, all 220 passed. `vitest.config.ts` now sets `fileParallelism: false`. Slower (about 5 minutes), but reliable.

**Not covered by automated tests:** the real Google sign-in through the company picker, and accepting an invitation in a browser. These are checked live on the deployed server with two Google accounts.
