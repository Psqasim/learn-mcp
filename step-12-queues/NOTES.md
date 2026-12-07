# Step 12 notes

Live server: https://learn-mcp-step-12.psqasim.workers.dev/mcp

## Resources

| Resource | Step 12 has its own | Name |
| --- | --- | --- |
| Worker | yes | `learn-mcp-step-12` |
| Queue | yes, new in this step | `learn-mcp-step-12-order-imports` |
| Dead-letter queue | yes | `learn-mcp-step-12-order-imports-dlq` |
| Durable Object | yes | `UserState` |
| D1 (sign-in data) | yes | `learn-mcp-step-12-auth` |
| KV (company settings cache) | yes | `learn-mcp-step-12-settings` |
| Hyperdrive, both configs | **no, step 9's** | `learn-mcp-step-09-db`, `learn-mcp-step-09-enterprise-db` |
| Neon branch | **no, shared with steps 8 to 11** | `step-08` |

The Neon branch is shared because the free plan allows 10 branches and the project is at that limit. This step adds two tables, `sales.imports` and `sales.import_rows` (`db/migrations/0013`), applied to both live databases; earlier steps don't read them.

## How an import works

1. `bulk_import_orders` (admins only) checks the header and the size, records the import, and sends the rows to the queue in messages of 50, each with the tenant envelope (company, user, request id). It answers at once with an import ID.
2. The same Worker consumes the messages. For each one it looks up again, in D1, whether that person is still an admin of that company, then writes the rows in one transaction under row-level security.
3. `get_import_status` counts the recorded rows and lists the first 20 failures. It shows a person only their own imports.

- **One row, one order, one product.** Columns: `order_date,customer,product,quantity`, and optionally `unit_price` (empty means today's list price).
- **Limits.** 100,000 characters (150,000 bytes), 1,000 rows, 500 characters a line.
- **Safe to repeat.** Each row is claimed by (company, import, row number) in the same statement that creates its order, so a message delivered twice creates nothing the second time. Sending the same file twice is a new import and does create the orders again; the tool description says so.
- **Retry or not.** A database or D1 failure retries the message. An unreadable message, an import that isn't this user's, or a person who may no longer import is not retried.
- **Removed or demoted mid-import.** The import is stopped with a reason; rows already written stay.
- **Dead-letter queue.** After 3 retries a message moves there; its consumer marks the rows failed, so the import finishes. It retries up to 100 times, up to 15 minutes apart. If even that fails, or the file was only partly queued, the status says **incomplete** after 48 hours, with how many rows were never processed.\n- **A limit of the role check.** Membership is in D1 and the orders are in Neon, so the check comes just before the write, not inside it. A demotion in that instant takes effect from the next batch.

In the Cloudflare dashboard both queues are under **Storage & Databases → Queues**.

## What happened in the clients (7 December 2026)

Both signed in as the same person in the same company.

| Client | Import | Result |
| --- | --- | --- |
| Claude (web) | 6 rows, 3 of them bad on purpose | 3 imported, 3 failed (unknown product, wrong date format, unknown customer) |
| ChatGPT, second try | 3 rows, 1 bad | 2 imported, 1 failed (unknown product) |

- **ChatGPT's first try was rejected.** The pasted CSV reached the server with a backslash at the end of each line, so the header did not match and nothing was imported (`chatgpt-backslash-rejected.png`). The status it showed next was the import Claude had started.
- **Permission.** ChatGPT asked before sending the file.

## File uploads, later

Today the CSV travels inside the tool call, so it passes through the model's context and must stay small. Once clients support the experimental File Uploads extension, the tool would hand out an upload target, for example a pre-signed Cloudflare R2 URL under `org:<orgId>:imports/`, the client would send the file there directly, and a consumer would read it from R2 and queue the rows.

## Checks

- 371 tests in 24 files pass, on the real Neon test databases, in a copy holding only the files to be committed, after a clean install and typecheck.
- `test/imports.test.ts` covers: batches of 50 with the envelope; good and bad rows; a second delivery, one after another and at the same moment, creating nothing new; a stopped import ignoring its dead letter; a file that can't be queued; an unfinished import reported incomplete; removal and demotion mid-import; a forged company or user in a message; another person's import ID; a failed lookup asking for a retry; the dead-letter consumer.
- The tests call the consumer directly with captured messages. Real retries and a real move to the dead-letter queue were not forced on the live queue.
- Isolation between two companies was shown by tests, not by hand with a second live account.

## Second-AI review (ChatGPT, 7 December 2026)

It read the code from a zip and did not run the tests. It found no cross-company or cross-user access, and no way to duplicate orders. Score 7.5 of 10.

| Finding | What changed |
| --- | --- |
| If the dead-letter consumer also kept failing, an import never finished | more retries with growing gaps, and an **incomplete** state after 48 hours; tested |
| A send failure partway could leave half a file | the file is queued in one call, the import is stopped on failure, and the error says to check the status before resending |
| A demotion between the check and the write | written above as a limit |
| Duplicate delivery was only tested one after another | a simultaneous test added |
| A dead letter could add failures to a stopped import | it now leaves a stopped import alone; tested |
| Screenshots missing from the zip | left out of the zip on purpose |

The screenshots were taken before these changes.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | the import started and its result |
| `claude-failed-rows.png` | the status with each failed row |
| `chatgpt-import-start.png` | the permission question before the import |
| `chatgpt.png` | the finished import with its failed row |
| `chatgpt-first-attempt.png`, `chatgpt-backslash-rejected.png` | the first try, rejected |
| `chatgpt-status-of-claude-import.png` | the status of the import started in Claude |

## Done when

- A file of past orders is imported in the background while the chat keeps answering.
- Good rows are saved once, bad rows are reported with the reason.
- An import cannot write into another company, and stops if its starter loses the right to import.

## Reflection (in my words)

- **What I learned:** a queue lets a tool answer at once, but delivery can repeat, so the database has to be what makes a second delivery harmless.
- **What was hard and how I got past it:** work that runs later cannot trust what was true when it started. Checking the person's membership and role again before each batch solved it.
- **What I will learn next on my own:** how to read queue metrics and find out why messages reach the dead-letter queue.
