# Step 08 notes

Live server: https://learn-mcp-step-08.psqasim.workers.dev/mcp

## Live test with two companies (ChatGPT)

Two accounts signed in to the same server, each in its own company, and both asked the same question:

> Using the stockroom step 8 connector, search the sales policy: can a salesperson give a new customer a discount on a first order? Cite the document and line, and tell me the exact percentage.

| Company | Answer | Cited |
| --- | --- | --- |
| A (first account) | up to 10% | `discounts`, line 3 |
| B (second account) | up to 5% | `discounts`, line 3 |

Company B was loaded with the enterprise policy set (5% rule, different from company A's 10%), in the same shared database. Each company got only its own rule, so nothing crossed between them.

Screenshots: `chatgpt-company-a.png` (10%) and `chatgpt-company-b.png` (5%).

## Problems found while connecting ChatGPT, and how they were fixed

Signing in the second account from ChatGPT failed three times in a row, each for a different reason.

1. **`invalid_client: Failed to fetch metadata document (network error or redirect blocked)`**
   - What happened: ChatGPT's client_id is a web address (Client ID Metadata Document). Better Auth keeps a copy of that document and, after about five minutes, asks ChatGPT "has it changed?". ChatGPT answers "no" with status 304. Our careful fetch in `src/cimd-fetch.ts` treated every 3xx answer as a redirect and refused it, including 304. So the first sign-in worked and later ones failed.
   - Fix: 304 now passes through; real redirects (301, 302, 303, 307, 308) are still refused. Covered by `test/cimd-fetch.test.ts` (5 tests).

2. **HTTP 500 on the authorize page**
   - What happened: the worker log said "This promise was created by a request that has since ended". The stock `cimd()` plugin keeps a cache and a list of fetches in progress in memory, shared by all requests. On Cloudflare Workers a promise made by one request cannot be finished by another, and ChatGPT sends several authorize requests a second apart.
   - Fix: `src/auth.ts` now uses `cimdWithoutSharedState`, which builds a fresh resolver for every call, so nothing is shared between requests. The cost is one small fetch of the client's document per sign-in (the allowlist, 5-second timeout and 64 KB limit still apply). There is no automated test for this one; it was confirmed by signing in again from ChatGPT, which then worked.

3. **Connected, but ChatGPT said the Step 8 tools were not available**
   - What happened: the plugin in the second ChatGPT account had been created with the address `https://learn-mcp-step-08.psqasim.workers.dev` without `/mcp`. The worker log showed ChatGPT posting to `/` instead of `/mcp`, so sign-in worked but the tool list never loaded.
   - Fix: the plugin was removed and created again with the address `https://learn-mcp-step-08.psqasim.workers.dev/mcp`. The tools then appeared.

## How well search by meaning works (real model, `bge-m3` on Workers AI)

The question set is `evals/retrieval.json`: 15 questions, of which 13 have an answer in the documents and 2 are not covered. The script is `npm run eval:retrieval`. It embeds the passages and the questions with the real model, ranks by cosine similarity and needs no database.

| Measure | Result |
| --- | --- |
| Right passage ranked first (top-1), over the 13 answerable questions | 12 of 13 |
| Right passage in the top 3 (hit@3), over the 13 answerable questions | 13 of 13 |
| Questions that use an exact term (such as a code or a number) | 3 of 3 |
| Answer-or-abstain accuracy at the chosen threshold, over all 15 | 93% |
| Best score of the two questions the documents do not cover | 0.423 and 0.383 |
| Lowest score of a correctly answered question | 0.703 |

- **Threshold:** `DEFAULT_MIN_SIMILARITY = 0.6` in `src/search.ts`. It sits between the best "not covered" score (0.423) and the lowest correct score (0.703). Caveat: only two questions are not covered, so the gap is measured on very little data and 0.6 should be rechecked with more such questions.
- **The one miss** is `shared-start-credit`: the right passage was not ranked first.
- **In CI** the same script runs with the offline test embedder (`npm run eval:retrieval:ci`, at 0.15, needing top-1 10, hit@3 11 and accuracy 0.8). That checks the plumbing and the scoring, not the real model's quality.

## Citations

Each passage is one numbered rule of a policy document, and `line` is its line number in that document (for example `discounts`, line 3). `search_sales_policy` returns the document, line and text of each passage, and returns `abstained: true` with no passages when the best score is below the threshold.

## HNSW and the query plan (`npm run explain:search`)

- No query plan used the HNSW index. With this little data the database reads the table in order (about 0.3 ms), which is faster than using the index.
- A `JOIN` placed before `ORDER BY ... LIMIT` also stops the planner from using HNSW, because the ordering is no longer over the vector column alone.
- Not yet checked against the pgvector docs: when the index is used and the search is then filtered by company (`org_id`), a small company can get fewer than the requested rows, because the index returns its nearest rows first and the filter removes some afterwards.

## Cost and storage

`bge-m3` costs $0.012 per million tokens, which is 1,075 neurons per million tokens. The free allowance is 10,000 neurons a day, and after that calls fail.

For 1,000 passages (about 35,000 tokens):

- Embedding: about 38 neurons, about $0.0004.
- Storage: 1,000 vectors of 1,024 numbers at 4 bytes each is about 4 MB.

## Review by a second AI, and what was done with it

The step's code was sent, as a zip without secret files, to ChatGPT for a read-only review. Each finding was checked against the code.

Fixed, each with a test:
- **Threshold compared after rounding:** a score of 0.5996 was rounded to 0.600 and passed a 0.6 threshold. `src/search.ts` now compares the exact score and rounds only the number shown. Test: `test/policy-limit.test.ts`.
- **50-documents limit under two writers at once:** the count and the insert were separate statements, so two admins adding together could both pass at 49. `replacePolicyDocument` now takes a per-company advisory lock inside its transaction. Test: `test/policy-limit.test.ts` adds two documents at the same time to a company with 49.
- **Search queries missing from the owner-role query check:** `search_sales_policy` and `find_products` now run through `test/query-check.test.ts`, so a missing `org_id` filter in either would show up even though row-level security hides the rows.

Known limits, not changed in this step:
- Replacing a policy document relies on the tool description telling the model to confirm with the user; the server does not ask by itself. A server-side confirmation (elicitation) belongs to step 16.
- CI runs the retrieval question set with the offline test embedder, so it checks the plumbing and the scoring but not the real model's quality; that is measured by running `npm run eval:retrieval` by hand.
- The 0.6 threshold rests on two "not covered" questions (see above); it should be checked again with more of them.

## A bug found along the way

Migration `0010_pgvector.sql` rewrote the `copy_demo_to` function from the body in migration `0005`, which dropped the step that copies the spreadsheet staging data. The tests caught it. Migration `0011_copy_demo_keep_sheet.sql` restores that step and keeps the new description column.

## Tests

Last full run: 19 test files, 281 tests, all passing, on the real test databases (shared and enterprise) as the connector role with row-level security forced. For this step they cover: cited answers and abstaining, enterprise 5% against shared 10%, member and admin access, the strict input schemas, cross-tenant isolation of search (including a decoy company in the same database), `add_policy_document` (admin only, replacing a document, injection text kept as plain text, rollback), the retrieval question set, the threshold rounding, the document limit under two writers, and the owner-role query check for both search queries.

## Practice questions

Practice: 1 A, 2 D, 3 B, 4 C, 5 B, 6 A, 7 D, 8 B, 9 C, 10 D

Score: 10 of 10. No misses to review.

## Done when

The server answers a policy question with the document and line it came from, or says plainly that the policies don't cover it, and it finds products by what they are for. Two companies asking the same question in ChatGPT got their own rule (10% and 5%), the real-model question set gives 12 of 13 first and 13 of 13 in the top three, and the cross-tenant tests pass.

## Reflection

- What I learned: a search by meaning only works when the passages and the questions are embedded by the same model, and a good search tool cites the document and line or abstains below a threshold chosen from measured questions, instead of guessing.
- What was hard and how I got past it: signing the second ChatGPT account in failed three different ways (a 304 answer refused as a redirect, a promise shared between requests that Workers does not allow, and a plugin address missing `/mcp`). I got past it by reading the Worker's live log with `wrangler tail` and the library's code, fixing one cause at a time and testing each fix by signing in again.
- What I will learn next on my own: how to choose the threshold with many more "not covered" questions, how search by words can sit beside search by meaning for exact codes, and how HNSW behaves when a larger table is filtered by company.
