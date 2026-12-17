# What is tested, and by what

All tests run in the Workers runtime against one real Postgres test database (`inventory_test`). On a developer's machine that is a database in the Neon project `stockroom-inventory`. CI runs the tests and the architecture check on every push, on a throwaway Postgres inside the job, with the same migrations, connector role and row-level security (`.github/workflows/step-21.yml`).

| Part of the server | Tests |
| --- | --- |
| Sign-in, tokens, scopes, consent page | `auth`, `security` ("tokens"), `cimd-fetch` |
| Stock, suppliers, dashboard, reorder suggestions | `inventory` |
| Stock movements, purchase orders, rules (including two at once) | `inventory` |
| Confirmations and manager-only actions | `security` ("purchase orders ask"), `inventory` |
| Injection in supplier terms and order notes | `security` ("text from records is data") |
| Companies, members, settings, invitations | `tenancy/` |
| One company can't reach another | `tenancy/cross-tenant`, `data-matrix`, `query-check`, `connector-role`, `tenancy/router` |
| Plans, limits, Stripe webhook | `billing` |
| Screens | `widgets` |
| Resources and prompts | `inventory` ("reference data"), `tenancy/cross-tenant` |
| Rate limit and audit log | `security` |
| Logs | `observability` |
| Eval set (25 prompts) and its grading | `evals` |
| Boundaries | `scripts/check-architecture.sh` |

## What each kind catches that the others don't

| Kind | Catches | Misses |
| --- | --- | --- |
| Unit | a wrong calculation or parser, in milliseconds | wiring, permissions, SQL |
| Integration over MCP | wiring, schemas, roles, one company seeing another's rows | what a model chooses |
| Data matrix and query check | a table without row-level security, a query without its own `org_id` filter | logic bugs inside one company |
| Evals | a reworded description that makes the model pick the wrong tool or screen | bugs in the code behind a tool |
| Architecture check | a new path around a boundary, before it has a bug | anything it can't find by searching text |

## The 25-prompt eval set

`evals/prompts.json` has 25 prompts, from a manager and from staff: reading stock, suggesting reorders, drafting and receiving orders, a rule change, plan and members. `test/evals.test.ts` checks that every tool, argument and screen it names really exists. `npm run evals` sends the prompts to the Claude API with the server's tool list and, for the reading prompts, with the server attached. It writes its results to `evals/results-automated.md`; it has not been run yet, so that file does not exist. The same prompts are tried by hand in Claude and ChatGPT and recorded in `evals/manual-results.md`.

## Running the tests on your own machine

1. `npm ci`
2. Make a Postgres database whose name ends in `_test` (a Neon database or a local one), with two roles: the owner, and `stockroom_app` (`LOGIN NOBYPASSRLS`, with a password). The migrations create the grants.
3. Put two connection strings in a git-ignored `.dev.vars.test`: `TEST_DATABASE_URL` (the owner) and `TEST_APP_DATABASE_URL` (`stockroom_app`), both for that database. The tests reset it, so never point them at a live database; `test/global-setup.ts` refuses a name that does not end in `_test`.
4. `npm test -- --testTimeout=120000 --hookTimeout=120000`

Against a database far away the full run takes about 20 minutes, because every tool call opens a new connection. CI uses a throwaway Postgres in the job and finishes in about two minutes (`.github/workflows/step-21.yml`).
