# Step 13 notes

Live server: https://learn-mcp-step-13.psqasim.workers.dev/mcp

## Resources

| Resource | Step 13 has its own | Name |
| --- | --- | --- |
| Worker | yes | `learn-mcp-step-13` |
| Workflow | yes, new in this step | `learn-mcp-step-13-sales-report` |
| Queue and dead-letter queue | yes | `learn-mcp-step-13-order-imports`, `learn-mcp-step-13-order-imports-dlq` |
| Durable Object | yes | `UserState` |
| D1 (sign-in data) | yes (the 10th and last D1 on the free plan) | `learn-mcp-step-13-auth` |
| KV (company settings cache) | yes | `learn-mcp-step-13-settings` |
| Hyperdrive, both configs | **no, step 9's** | `learn-mcp-step-09-db`, `learn-mcp-step-09-enterprise-db` |
| Neon branch | **no, shared with steps 8 to 12** | `step-08` |

The Neon branch is shared because the free plan allows 10 branches and the project is at that limit. This step adds one table, `sales.reports` (`db/migrations/0014`), applied to both live databases; earlier steps don't read it.

## How a report works

1. `start_sales_report` records the report in Neon, starts a Workflow run with the same ID and the tenant envelope (company, user, request id), and answers at once.
2. The run's steps: `check-request`, `read-orders-page-N` (200 orders a page), `compute-totals`, `save-report`, `wait-for-approval`, `publish-report`.
3. `get_report_status` gives the state, the current step, the reason if it ended badly, and a short summary once the figures are ready.
4. `approve_report` (admins only) sends the approval event. Right before publishing, the run looks up again in D1 that the approver is still an admin and the starter still a member.

- **States:** `running`, `awaiting_approval`, `published`, `refused`, `expired`, `failed`.
- **Who sees what.** Before publishing, only the person who started it and the company's admins. After publishing, everyone in the company. Another company gets "No such report".
- **The period** is the 12 months ending today, or ending on `endDate`.
- **Safe to repeat.** A step only reads, or changes a row that is still in the expected state.
- **Frozen set of orders.** The first step notes the newest order, so orders recorded while it runs don't shift the pages.
- **Approval timeout:** 3 days, then `expired`.
- **Limits.** 200 pages (40,000 orders); a bigger year fails with a reason. A report keeps its top 50 products and customers; the tool shows 5.
- **A run that is gone.** If the Workflow has errored, or was never created and the row is over 5 minutes old, the status says `failed`. The row itself is not rewritten: the status tool only reads.
- **A limit of the role check.** Membership is in D1 and the report is in Neon, so the check comes just before the write, not inside it.

## Watching runs, and testing a retry

- In the Cloudflare dashboard open **Workflows → `learn-mcp-step-13-sales-report`** and pick a run to see each step, its attempts and its duration. From a terminal: `npx wrangler workflows instances describe learn-mcp-step-13-sales-report <report id>`.
- The retry is tested in `test/reports.test.ts` ("repeats only a step that failed"): the test makes `read-orders-page-1` fail twice and the run still finishes. A failed step was not forced on the live Workflow.

## What happened in the clients (7 December 2026)

Both signed in as the same person, the company's admin.

| Client | Report | Result |
| --- | --- | --- |
| Claude (web) | `58fe3a5e…` | built, awaiting approval, approved, published |
| ChatGPT | `65a1d970…` | built, awaiting approval, approved, published |

- Both reports gave 144 orders, 893 units and 433,200.00. The company has 148 orders; the other 4 are dated before the period.
- Both runs show **Completed** in `wrangler workflows instances list`.
- **Permission.** ChatGPT asked before approving.

## Checks

- All 386 tests in 25 files pass on the real Neon test databases, in a copy holding only the files to be committed, after a clean install and typecheck. The network to Neon dropped during that run: 22 files passed in it, and the other 3 passed when run again.
- `test/reports.test.ts` covers: the same totals whatever the page size, checked against SQL; start, wait, approve, publish; a failed step retried; a step that keeps failing; **the approver demoted between approval and publish, so nothing is published**; the starter removed; the approval timeout; another company and a colleague refused; forged parameters changing nothing; a run never created shown as failed; a bad approval event counted as a failure, not an expiry.
- Isolation between two companies was shown by tests, not by hand with a second live account.

## Second-AI review (ChatGPT, 7 December 2026)

It read the code from a zip and could not run the tests. It found no cross-company or cross-user access. Score 8.5 of 10.

| Finding | What changed |
| --- | --- |
| A report whose Workflow was never created could stay `running` forever | shown as `failed` after 5 minutes; tested |
| If recording a failure also failed, the row stays open | the status already shows `failed`; the row is left, written above |
| Exactly 40,000 orders failed the 200-page limit | each page now looks one order ahead; tested at the boundary of one page |
| Any error while waiting was called "expired" | only a timeout is; other errors are `failed`; tested |

The screenshots were taken before these changes.

## Screenshots

| File | Shows |
| --- | --- |
| `claude-report-started.png` | the report started and ready for approval |
| `claude-awaiting-approval.png` | the status while awaiting approval |
| `claude.png` | approved and published |
| `chatgpt-report-started.png` | the report started and ready for approval |
| `chatgpt-awaiting-approval.png` | the status, and the permission question before approving |
| `chatgpt.png` | approved and published |
| `chatgpt-published-status.png` | the status after publishing |

## Done when

- A yearly report is built in the background while the chat stays free.
- Nothing is published until an admin approves, and the right to approve is checked again at that moment.
- A run can't read or publish anything for another company.

## Reflection (in my words)

- **What I learned:** a Workflow saves each finished step, so a failure repeats one step, not the whole job, and it can wait days for a person without anything running.
- **What was hard and how I got past it:** an approval is true only at the moment it is given. Looking the approver and the starter up again right before publishing fixed that.
- **What I will learn next on my own:** how to change a Workflow's steps safely while old runs are still waiting.
