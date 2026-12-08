Live server: https://learn-mcp-step-17.psqasim2.workers.dev/mcp

# Step 17 notes

How the server is tested is in [TESTING.md](TESTING.md), where to look when something breaks in [OBSERVABILITY.md](OBSERVABILITY.md), the boundaries in [ARCHITECTURE.md](ARCHITECTURE.md), and the eval results in [evals/manual-results.md](evals/manual-results.md).

## Resources

On the same second free Cloudflare account as steps 14 to 16.

| Resource | Step 17 has its own | Name |
| --- | --- | --- |
| Worker | yes | `learn-mcp-step-17` |
| Events, import and dead-letter queues | yes | `learn-mcp-step-17-events`, `-order-imports`, `-order-imports-dlq` |
| Workflow | yes | `learn-mcp-step-17-sales-report` |
| Durable Object | yes | `UserState` |
| D1 (sign-in data) | yes | `learn-mcp-step-17-auth` |
| KV (company settings cache) | yes | `learn-mcp-step-17-settings` |
| Rate limit | yes | `REQUEST_LIMIT`, namespace 1701 |
| Hyperdrive, both configs | **no, shared with steps 14 to 16** | `learn-mcp-step-14-db`, `learn-mcp-step-14-enterprise-db` |
| Neon branch | **no, shared with steps 8 to 16** | `step-08` |

The Neon branch is shared because the free plan's branch limit is reached. This step adds no migration.

## What changed

- **Logs:** one structured line for every MCP request, tool call and queue batch, with company, user, request id, duration and result. No argument values.
- **Traces:** a span for each tool call, database transaction, queue send and workflow call.
- **Architecture check:** nine boundaries in `ARCHITECTURE.md`, enforced by `scripts/check-architecture.sh`.
- **CI:** `.github/workflows/step-17.yml` runs the check, the typecheck, the retrieval eval and all tests on every push, including the cross-tenant tests. It uses a Postgres with pgvector inside the job, not Neon.
- **Evals:** 30 prompts in `evals/prompts.json` and an `npm run evals` script.
- **From the evals:** company settings now ask for confirmation, and five tool descriptions no longer tell the model to ask in chat first.

## Evals: manual pass only

The Claude API account has no credits, so there is no automated run. All 30 prompts were typed into claude.ai and ChatGPT instead; which tool ran was read from the server's audit log. Neither it nor the logs hold argument values, so the manual pass grades the tool and the widget, not the arguments; `evals/prompts.json` lists the expected arguments for the automated run.

| Client | First pass | Final |
| --- | --- | --- |
| claude.ai | 30 of 30 | 30 of 30 |
| ChatGPT | 28 of 30 | 30 of 30 |

- **The two ChatGPT failures** were `update_company_settings` and `invite_member`: their descriptions said to confirm with the user first, so ChatGPT asked in chat and never called them.
- **Claude, same descriptions,** called both at once. For the settings that meant the currency changed with no question, so the server now asks.
- **Data already on screen can replace a call.** When questions followed charts in one chat, both clients answered some from what was there. Those first tries are noted under the results table and not counted.

## The architecture check catches a driver import

`import { Client } from "pg";` was added to `src/draft-tools.ts` on purpose, then removed. The check exited 1:

```
FAIL R1: only src/db.ts imports the database driver (types are allowed)
  src/draft-tools.ts:1:import { Client } from "pg";
Architecture check failed.
```

It is a text search, so it does not catch an indirect way round a rule; the header of the script says what it misses.

## Checks

- All 460 tests in 30 files pass on the real Neon test databases.
- The same 460 tests pass in CI on its own Postgres: [run 48120041819](https://github.com/Psqasim/learn-mcp/actions/runs/48120041819), commit d12684c, about three minutes.
- Two tests added after that run (failure logs carry no error message) pass locally with the rest of `test/observability.test.ts`.
- In a copy holding only the files to be committed: a clean install, the typecheck, the architecture check and the retrieval eval pass.
- The architecture check was seen failing, as shown above.

## CI runs on its own Postgres

The first run used the Neon test databases and was cancelled at its 45-minute limit: from GitHub's runner a single tool call took several seconds, and 16 of 30 files had finished, with three tests timed out. CI now starts a Postgres with pgvector inside the job and needs no secrets. It applies the same migrations and signs the Worker in as `stockroom_app`, so row-level security applies there too. It does not show anything about Neon itself; the full suite on the Neon test databases is run from my machine.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | the sales chart from `get_sales_summary` in claude.ai |
| `chatgpt.png` | the same chart in ChatGPT |
| `claude-settings-confirm.png` | the new question before the currency changes |
| `claude-invite-request.png` | the question before an invitation |
| `eval-results.png` | the manual pass results table |
| `trace.png` | a trace of `tool invite_member` with its database transactions |
| `ci-pass.png` | the green CI run |
| `logs.png` | Workers Logs for the last 24 hours, with a `tool` column naming each call (the search suggestions are open above it) |
| `metrics.png` | the Worker's metrics for the last 24 hours: 267 invocations, 0 errors |

## Done when

- A change that breaks a boundary, a test or the retrieval score fails in CI.
- Every tool call can be found in the logs and followed in a trace.
- The model picks the expected tool for all 30 prompts in both clients.

## Reflection (in my words)

- **What I learned:** a tool description is part of the code: one sentence made one client call the tool and another only talk about it.
- **What was hard and how I got past it:** prompts typed one after another were answered from the chat, so I ran them again in new chats and checked the audit log for the real call.
- **What I will learn next on my own:** how to run the same evals automatically on every release.
