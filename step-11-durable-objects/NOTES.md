# Step 11 notes

Live server: https://learn-mcp-step-11.psqasim.workers.dev/mcp

## Resources

| Resource | Step 11 has its own | Name |
| --- | --- | --- |
| Worker | yes | `learn-mcp-step-11` |
| Durable Object class | yes, new in this step | `UserState` (SQLite storage) |
| D1 (sign-in data) | yes | `learn-mcp-step-11-auth` |
| KV (company settings cache) | yes | `learn-mcp-step-11-settings` |
| Hyperdrive, both configs | **no, step 9's** | `learn-mcp-step-09-db`, `learn-mcp-step-09-enterprise-db` |
| Neon branch | **no, shared with steps 8 to 10** | `step-08` |

The Neon branch is shared because the free plan allows 10 branches and the project is at that limit. This step adds no tables, so it reuses step 9's Hyperdrive configs (query caching off).

## What the Durable Object holds

One object per user per company, named `org:<orgId>:user:<userId>` from the verified token (`tenantObjectName` in `src/tenant.ts`). No tool takes either id. The `/mcp` handler stays stateless.

| Tool | What it does | Annotations |
| --- | --- | --- |
| `add_to_draft` | sets the customer and/or adds products; the same product adds up | write, not destructive, not idempotent |
| `view_draft` | shows the draft | read-only |
| `clear_draft` | throws the draft away | write, destructive, idempotent |
| `submit_draft` | records the draft as an order with the same `createOrder` as `create_order` | write, not destructive, not idempotent |

- **Cleared only after saving.** A failed save keeps the draft. While a submit is unfinished nothing can be added, and the 24-hour alarm leaves the draft alone while it is running. If a submit never reports back, after a minute it can be submitted again or cleared.
- **One order per draft.** Submitting locks the draft, so of two simultaneous submits one is refused. The order number is fixed at the first submit, so if an order was saved but the answer was lost, a retry is refused by the database's unique key.
- **Rate limit.** At most 20 calls to tools that change something, per user in each company, in any 60 seconds, including the earlier ones (`create_order`, the admin tools). It is checked before the work, so a call that then fails (an empty draft, a wrong name) still counts; a call refused by the limit does not. The error says how many seconds to wait. If the counter cannot be reached, the write is refused.
- **Alarm.** Every change to the draft moves an alarm 24 hours ahead; when it fires, an untouched draft is removed.
- **Names are checked at submit**, not while the draft is built.

In the Cloudflare dashboard the objects are under **Storage & Databases → Durable Objects**, as `learn-mcp-step-11_UserState`.

## What happened in the clients (7 December 2026)

Both signed in as the same person in the same company, so both used the same object.

| Client | Draft | Rate limit |
| --- | --- | --- |
| Claude (web) | built over three messages, recorded as `SO-20261207-8A2A4903` | reported 24 calls: 18 allowed, 6 refused with retry times of 1 to 3 seconds |
| ChatGPT | built over three messages, asked for confirmation, recorded as `SO-20261207-5760A638` | reported 25 calls: 12 allowed, 13 refused (14 seconds in the quoted error) |

- Claude's 18 matches the limit if its two earlier changes were still inside the same minute.
- After ChatGPT's test the draft held 32 units, more than the 12 its report counts. Its run took 90 seconds, longer than the 60-second window, so more than 20 changes in total are allowed; what it actually sent was not checked.

## Checks

- Tests run on the real Neon test databases. `test/draft.test.ts` covers: the draft over several calls; kept when the order fails; two simultaneous submits; a retry after a lost answer; the same user id in two companies never sharing a draft; 50 simultaneous counter calls allowing exactly 20; every write tool checking the limit; the alarm.
- 352 tests in 23 files, run in a copy holding only the files to be committed, after a clean install and typecheck. In the last full run 351 passed and one failed while a Neon connection dropped; its file passed (13 of 13) when run again.
- Dropped Neon connections ("Connection terminated unexpectedly") were seen in several runs; one full run did not finish within 10 minutes because of them. The cause was not found.
- Isolation between two companies was shown by tests, not by hand with a second live account.
- The 24-hour expiry was tested by moving the stored time back, not by waiting.

## Second-AI review (ChatGPT, 7 December 2026)

It read the code from a zip and did not run the tests. It found no cross-company or cross-user leak. Score 7.5 of 10.

| Finding | What changed |
| --- | --- |
| A save slower than the 60-second lock let additions in, then removed them | additions are refused until the submit reports back; tested |
| The alarm could remove a draft during its submit | the alarm waits for the submit; tested |
| "The draft is now empty" was said even if clearing failed | the answer now says it could not be cleared; **not tested** |
| The limit counts calls, not successful changes | kept; the wording above says so |
| Screenshots missing from the zip | they were left out of the zip on purpose |

The screenshots were taken before these changes.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | the draft shown and then recorded |
| `claude-draft-build.png` | the first draft messages |
| `claude-rate-limit.png` | the rate-limit error, then the draft cleared |
| `chatgpt.png` | the draft built, and the confirmation question |
| `chatgpt-draft-build.png` | the first draft messages |
| `chatgpt-submitted.png` | the recorded order |
| `chatgpt-rate-limit.png`, `chatgpt-after-rate-limit.png` | the rate-limit error, then the draft cleared |

## Done when

- An order can be built over several messages and recorded, and the draft survives between requests.
- Each person in each company has a separate draft and a separate limit.
- Too many changes in a minute get a clear error that says when to try again.

## Reflection (in my words)

- **What I learned:** the Worker can stay stateless while a Durable Object keeps the small state that must be exact, and because one object does one thing at a time, simultaneous calls cannot slip past a limit.
- **What was hard and how I got past it:** a draft submitted twice, or saved with the answer lost, could record two orders. Locking the draft and fixing the order number at the first submit closed that.
- **What I will learn next on my own:** how Durable Objects hibernate and what they cost when there are many users.
