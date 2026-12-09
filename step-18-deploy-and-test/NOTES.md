Live server: https://learn-mcp-step-18.psqasim2.workers.dev/mcp

# Step 18 notes

Staging, for release candidates: https://learn-mcp-step-18-staging.psqasim2.workers.dev/mcp

How the environments differ is in [ENVIRONMENTS.md](ENVIRONMENTS.md), how a release goes in [RELEASE.md](RELEASE.md), and what I tried in Claude and ChatGPT in [TEST-PLAN.md](TEST-PLAN.md). The tests, logs and boundaries from step 17 are unchanged ([TESTING.md](TESTING.md), [OBSERVABILITY.md](OBSERVABILITY.md), [ARCHITECTURE.md](ARCHITECTURE.md)).

## What changed from step 17

- One `wrangler.jsonc` now describes two Workers: production at the top level (`learn-mcp-step-18`) and `env.staging` (`learn-mcp-step-18-staging`). Wrangler does not copy bindings into an environment, so staging repeats every binding with its own resource.
- `npm run deploy:staging`, `deploy:production`, `d1:migrate:staging`, `d1:migrate:production`, `migrate:staging`, `seed:mine:staging`, `embed:staging` and `smoke` are new. Both deploy scripts build the widgets first (the first pipeline run failed because they did not).
- `scripts/smoke.mjs` checks a deployed environment without signing in: `/mcp` answers 401 with a pointer to its own sign-in metadata, the metadata names that environment's URL, an oversized body is refused and an unknown path is a 404. It tries each check up to four times, because a Worker deployed a moment ago sometimes answers 404 from an edge location that has not got it yet.
- `scripts/evals.mjs` now exits with 1 when fewer than `EVAL_MIN_PASS` (default 0.9) of the prompts pass.
- `.github/workflows/step-18.yml` (at the repository root): `check` on every push to this step, then `staging` on main, then `production`, which waits for my approval.
- New files: `ENVIRONMENTS.md`, `RELEASE.md`, `TEST-PLAN.md`.

## Resources

All on the second Cloudflare account (`psqasim2`), because the first is full at 10 D1 databases.

| | Production | Staging |
| --- | --- | --- |
| Worker | `learn-mcp-step-18` | `learn-mcp-step-18-staging` |
| D1 | `learn-mcp-step-18-auth` | `learn-mcp-step-18-staging-auth` |
| KV | `learn-mcp-step-18-settings` | `learn-mcp-step-18-staging-settings` |
| Queues | `learn-mcp-step-18-events`, `-order-imports`, `-order-imports-dlq` | the same names with `-staging` after `step-18` |
| Workflow | `learn-mcp-step-18-sales-report` | `learn-mcp-step-18-staging-sales-report` |
| Neon database | `neondb` and `stockroom_enterprise` | `stockroom_staging` and `stockroom_enterprise_staging` |
| Hyperdrive | step 14's two configs | `learn-mcp-step-18-staging-db` and `-enterprise-db` |
| Secrets | four, their own | four, their own (different `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY`) |

Two free-plan limits shaped this, recorded here as in earlier steps:

- Neon's free plan allows 10 branches and all are used by earlier steps that are still being graded, so staging is a second **database** on the same branch (`step-08`), not a second branch. Its tables, row-level security and Hyperdrive config are separate; the branch's compute is shared. Both staging Hyperdrive configs connect as `stockroom_app` (checked with `wrangler hyperdrive get`: user `stockroom_app`, caching disabled). The first time I created them they connected as the owner, which can skip row-level security, and I changed the user before deploying anything.
- Production reuses step 14's two Hyperdrive configs, as steps 15 to 17 did, so it shares the `step-08` branch's `neondb` with earlier steps. The demo companies of this step are new ones (new D1), seeded separately.

## No custom domain

I have no domain to put on Cloudflare, so both environments stay on `workers.dev`. The domain would be a `routes` entry with `custom_domain: true` on the production environment, and clients would reconnect once because a token's audience is the server's address (ENVIRONMENTS.md).

## The pipeline

1. `check`: architecture check, typecheck, retrieval question set and all 462 tests (the cross-tenant suite included) on a Postgres inside the job.
2. `staging` (only on main, after `check`): D1 migrations, `deploy:staging`, `smoke` against staging, the tenant isolation check on staging's own database (`scripts/isolation-check.mjs`, which fails when its secret is missing), and the tool-choice evals if an Anthropic key and an access token are in the `staging` environment. I have no API credits, so the evals print a warning and are skipped, as in step 17.
3. `production` (after `staging`, and only after I approve): the job belongs to the GitHub Environment `production`, which has me as the required reviewer, with the administrator bypass turned off. Its first step, `npm run signoff`, stops unless the environment variable `RELEASE_SIGNOFF_VERSION` equals the version in `package.json`: that variable is my written record that the manual pass in TEST-PLAN.md was done on staging for this version, so skipped evals cannot slip through. Then D1 migrations, `deploy:production`, `smoke`.

The Cloudflare token for the pipeline is limited to Workers Scripts, KV, D1, Queues and Hyperdrive on this account, plus Workers AI read and account settings read. It sits in the two GitHub Environments' secrets, never in the repository. Neon migrations are not run by the pipeline: the owner connection string stays on my machine (RELEASE.md).

Run [48354021955](https://github.com/Psqasim/learn-mcp/actions/runs/48354021955), commit 15e6fae: `check` 2m15s, `staging` 43s, then waiting, then my approval, then `production` green. The run before it (commit d7bca78) failed at `staging`: wrangler could not find `widgets.generated`, because only `npm run deploy` built the widgets first. The widgets build now sits inside both deploy scripts.

## Cross-client run on staging

Not the whole of TEST-PLAN.md (42 rows in two clients) but the rows that match this release, in new chats, with only the staging connector on.

- Claude, company A (staging): latest orders and a sales chart showed their widgets; a policy question answered with its source; "Record 3 units of Tea 450g for Ali General Store" asked me to type ORDER and recorded one order after I did; "Change our currency to AED" asked me to type CHANGE and I declined; the total then read 149.
- ChatGPT, company B (staging): the orders table showed and the total read 148.
- Checked in the database, not only in the chats: company A has 149 orders and company B 148 on staging, and no currency override exists, so the declined change really changed nothing.
- Production, Claude (company A) and ChatGPT (company B): latest orders showed 148 orders in each, so the order recorded on staging is not on production. I declined the currency change there too.

Rows I did not run on this release: the other write tools, the report and import flows, skills, and the staging token being refused by production. They did not change since step 17, where the same tools were tried in both clients.

## Tenant isolation

- The cross-tenant suite is part of `check`, which has to pass before anything is deployed.
- Staging and production share no data: different D1 databases, KV namespaces, queues, Durable Object namespaces, Neon databases and secrets. The order recorded on staging is absent on production (above).
- Each environment has two companies (A in Claude, B in ChatGPT). On staging A has 149 orders and B 148.
- The cross-tenant test suite resets its database, so it cannot run on staging; it runs on a throwaway Postgres built from the same migrations. For staging's own database there is a separate, read-only check, `npm run isolation:staging`, that runs in the pipeline before production. As the connector role (`stockroom_app`) it checks, in a transaction that is rolled back, that the role cannot bypass row-level security, that RLS is enabled and forced on all 15 tables with an `org_id`, that company A sees its own 794 rows and none of company B's and company B its own 779 and none of A's, that with no company set nothing is visible, and that company A cannot insert an order for B (the row-level policy stops it) nor move or delete B's orders. All 11 checks passed on staging, and the order counts were the same afterwards (149 and 148).

## Rollback practice (staging)

`wrangler rollback <version> --env staging --message "practice rollback"` returned staging from `0f4cbb4f` to its first version `efb65fe7`; `deployments list` showed the new deployment and the smoke checks passed. Then `wrangler rollback 0f4cbb4f-… --env staging` put it forward again, and the smoke checks passed. Production was not touched.

Versions: production `7f97a01f` (0.18.0), staging `0f4cbb4f` (0.18.0), both deployed by the pipeline. 0.18.1 adds the staging isolation check and the sign-off gate.

## Checks

- 460 of 462 tests passed on the Neon test databases; the two that failed (`sales.test.ts`, `tasks.test.ts`) timed out on Neon's slow connection and passed on their own with longer limits (26 of 26).
- All 462 pass in CI on its own Postgres: the `check` job of run 48354021955, about two minutes. Three more tests (the release sign-off) were added after that run.
- Typecheck and the architecture check (9 rules) pass. `npm run deploy:staging -- --dry-run` works from a folder without `widgets.generated.ts`.
- The smoke script passes on both environments.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | production in Claude: the orders table, 148 orders |
| `chatgpt.png` | production in ChatGPT: the same table, 148 orders |
| `claude-staging-confirm.png` | staging: the question before an order is recorded |
| `claude-staging.png` | staging: the total is 149 after that order |
| `chatgpt-staging.png` | staging in ChatGPT (company B): 148 orders |

## Done when

- A push runs the tests, a merge to main puts the release on staging, and production only changes after I approve it.
- Staging and production share no data, secrets or queues.
- A bad release can be undone with one command, and I have done it once on staging.

## Reflection (in my words)

- What I learned: CI means every push runs the architecture check, the typecheck and the tests by itself. CD means that once they are green the release goes to staging with a smoke test by itself, and production sits behind a protected GitHub Environment where a required reviewer has to approve. A bad release is undone with one command, `wrangler rollback`. Staging only helps if it shares nothing with production, down to the database user.
- What was hard and how I got past it: my first pipeline run failed because the deploy script did not build the widgets, and my staging Hyperdrive configs used the owner role by mistake; I read the job log and checked each config with `wrangler hyperdrive get` before anything went live.
- What I will learn next on my own: adding a real custom domain, and running the evals in the pipeline once I have API credits.
