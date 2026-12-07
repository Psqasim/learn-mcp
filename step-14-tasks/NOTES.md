# Step 14 notes

Live server: https://learn-mcp-step-14.psqasim2.workers.dev/mcp

## Resources

This step is deployed to a **second free Cloudflare account**: the first one holds 10 D1 databases (steps 4 to 13), which is the free plan's limit.

| Resource | Step 14 has its own | Name |
| --- | --- | --- |
| Worker | yes | `learn-mcp-step-14` |
| Workflow | yes | `learn-mcp-step-14-sales-report` |
| Queue and dead-letter queue | yes | `learn-mcp-step-14-order-imports`, `learn-mcp-step-14-order-imports-dlq` |
| Durable Object | yes | `UserState` |
| D1 (sign-in data) | yes | `learn-mcp-step-14-auth` |
| KV (company settings cache) | yes | `learn-mcp-step-14-settings` |
| Hyperdrive, both configs (caching off) | yes | `learn-mcp-step-14-db`, `learn-mcp-step-14-enterprise-db` |
| Neon branch | **no, shared with steps 8 to 13** | `step-08` |

The Neon branch is shared because the free plan allows 10 branches and the project is at that limit. This step adds one migration, `db/migrations/0015`, applied to both live databases: two new report states and two new columns on `sales.reports`.

## How the report task works

- The server advertises the `io.modelcontextprotocol/tasks` extension. A client says on each request whether it supports it.
- `generate_sales_report` starts the step 13 Workflow. A client with Tasks gets a task whose ID is the report ID and the Workflow instance ID. Any other client gets the report ID and follows it with `get_report_status`.
- The `TaskStatus` screen shows progress, then the figures.
- **A period longer than a year** (up to 5 years) must be confirmed first. With Tasks the task waits in `input_required` and the answer arrives through `tasks/update`; the Workflow gives up after a day. Without Tasks the tool starts nothing until it is called again with `confirm` set to true.

| Report row | Task status |
| --- | --- |
| figures saved | `completed`, with the report as the result |
| waiting for the confirmation | `input_required` for the person who started it, `working` for an admin |
| running | `working`, with a progress message |
| cancelled or refused | `cancelled` |
| anything else | `failed` |

- **Cancel.** `tasks/cancel` marks the row cancelled, then asks Cloudflare to terminate the Workflow run. If that fails it is logged, the run can no longer save anything, and cancelling again retries it. Only the starter or an admin may cancel; a finished task stays as it is.
- **The order count in the question** is the count at that moment. The report holds the orders recorded up to the answer.
- **Who sees a task.** The same rule as the report: the starter and the company's admins before publishing. Another company gets "unknown task".
- **Authority at run time.** After the confirmation, the Workflow checks again that the starter is still a member. If not, the report is cancelled.
- **Approval is unchanged.** A completed task means the figures are ready; publishing still needs `approve_report` from an admin.

## Client support status

- The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix), read on 7 December 2026, listed no client under Tasks.
- In the live test, Claude (web) and ChatGPT both got the fallback: a report ID, and a question in the chat before the long report. The server only does that for a request without the Tasks capability.
- So `tasks/get`, `tasks/update` and `tasks/cancel` were exercised by tests, not by either client.

## What happened in the clients (8 December 2026)

Both signed in as the same person, the company's admin. Neither report was approved.

| Client | Period | Result |
| --- | --- | --- |
| Claude (web) | 12 months | 433,200.00, 144 orders, 893 units |
| Claude (web) | from 2025-01-01 | asked first, then 447,870.00, 148 orders, 917 units |
| ChatGPT | 12 months | 433,200.00, 144 orders, 893 units |
| ChatGPT | from 2025-01-01 | asked first, then 447,870.00, 148 orders, 917 units |

- All four Workflow runs reached `wait-for-approval`.
- The server's day is in UTC. Both clients first offered 8 December as the end date while it was still 7 December in UTC; the server refused a future date, and they used the 7th.

## Checks

- All 401 tests in 26 files pass on the real Neon test databases, in a copy holding only the files to be committed, after a clean install and typecheck.
- `test/tasks.test.ts` covers: a task from start to finished report; the confirmation and its refusal; cancel terminating the Workflow; **another company's task ID refused by `tasks/get`, `tasks/update` and `tasks/cancel`**; a colleague refused; **the starter removed while the task waits in `input_required`, so it is cancelled**; the fallback for clients without Tasks.
- Isolation between two companies was shown by tests, not by hand with a second live account.

## Second-AI review (ChatGPT, 8 December 2026)

It read the code from a zip and could not run the tests. It found no cross-company or cross-user access. Score 8.5 of 10.

| Finding | What changed |
| --- | --- |
| A failed termination was only logged | cancelling again retries it; wording above corrected |
| The completed task's `result` carries its own `resultType` | kept: the extension says `result` is the original request's result, and 2026-07-28 requires `resultType` on results |
| The question's order count could differ from the report | the orders are now frozen after the answer, and the question says "so far" |
| A cancel racing the confirmation still read all the orders | the run now stops there; tested |
| A repeated answer is not deduplicated | no change: the run waits for one answer and takes the first |

## Screenshots

| File | Shows |
| --- | --- |
| `claude-starting.png` | the request |
| `claude-report-running.png` | the report running |
| `claude.png` | the report finished, waiting for approval |
| `claude-summary.png`, `claude-status.png` | the figures and the status tool's answer |
| `claude-confirmation.png` | the long period: nothing started until confirmed |
| `claude-long-report.png` | the long report after confirming |
| `chatgpt.png` | the report started, with the finished figures beside it |
| `chatgpt-status.png`, `chatgpt-top-customers.png` | the figures and the approval state |
| `chatgpt-confirmation.png` | the long period: asked to confirm |
| `chatgpt-long-report.png`, `chatgpt-long-report-started.png` | the long report after confirming |

## Done when

- A report can be followed as a task, from start to result, and cancelled.
- A client without Tasks still gets the same report.
- A task from another company can't be read, answered or cancelled.

## Reflection (in my words)

- **What I learned:** a task is a handle on work that is already running somewhere else, so the client can come back for the answer instead of waiting inside one tool call.
- **What was hard and how I got past it:** neither client I use supports Tasks yet. A plain fallback kept the feature working, and tests covered the task methods.
- **What I will learn next on my own:** how a client that supports Tasks shows progress and the confirmation question.
