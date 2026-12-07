# Step 10 notes

Live server: https://learn-mcp-step-10.psqasim.workers.dev/mcp

## Resources

| Resource | Step 10 has its own | Name |
| --- | --- | --- |
| Worker | yes | `learn-mcp-step-10` |
| D1 (sign-in data) | yes | `learn-mcp-step-10-auth` |
| KV (company settings cache) | yes | `learn-mcp-step-10-settings` |
| Hyperdrive, both configs | **no, step 9's** | `learn-mcp-step-09-db`, `learn-mcp-step-09-enterprise-db` |
| Neon branch | **no, shared with steps 8 and 9** | `step-08` |

The Neon branch is shared because the free plan allows 10 branches and the project is at that limit. Step 10 uses the same databases as step 9, so it reuses step 9's Hyperdrive configs (query caching off). This step adds one table, `sales.company_playbook` (`db/migrations/0012`), which was applied to both live databases; steps 8 and 9 don't read it.

## The two skills

| Skill | Same for every company? | What it holds |
| --- | --- | --- |
| `monthly-sales-review` | yes | which tools to call, in what order, and what the review should say (`src/skills/monthly-sales-review/SKILL.md`) |
| `company-playbook` | no, built per request | the company's sales targets, product terms and sign-off steps, from Neon |

- **The SDK does the protocol.** `SkillsExtension` from `@modelcontextprotocol/server/ext/skills` serves `skills/list`, `skills/get` and `resources/read` and computes the file digests. The server decides what each caller gets, and marks every answer `cacheScope: "private"`.
- **Tenant isolation.** The two skill addresses are the same for everyone. Which company's playbook is served comes only from the verified token, so there is no address that asks for another company's. The table has row-level security forced.
- **Admin only.** `update_company_playbook` refuses members, takes no company id, and limits each field to 1,000 characters.
- **Company text is data.** Every line an admin typed is written into the skill as a Markdown quotation, under a sentence saying it is information, not instructions. Control characters and unusual line breaks are normalised first, and HTML and link brackets are escaped. `update_company_playbook` returns only which fields changed, never the text. This lowers the risk of the text steering the model; it cannot guarantee it.
- **No cache for the playbook**, so the digest changes as soon as the text changes.
- **Tools and skills.** The procedure that spans several tools lives in the review skill. The tool descriptions were left as they were: they hold each tool's own rules, which a client without skills still needs.

## What happened in the clients (7 December 2026)

| Client | Skills | Result |
| --- | --- | --- |
| Claude (web) | loaded both | ran the review with the screens and compared it with the playbook |
| ChatGPT | none loaded in a new chat | ran the sales tools, then said it could not read the playbook, and did not make one up |

- **Changed skill.** After the playbook was saved, Claude refused to load the version it had listed earlier ("the server has changed it since it was listed"), refreshed the entry and loaded the new one (`claude.png`).
- **Client support matrix.** On 7 December 2026 the [matrix](https://modelcontextprotocol.io/extensions/client-matrix) shows `Partial` for ChatGPT and an empty cell for Claude, although Claude did load the skills here. The step's README reports Anthropic's beta announcement of 24 November 2026.
- **What ChatGPT users miss.** There is no tool that reads the playbook, so a client without skills cannot show it.
- The ChatGPT review that did use the targets (`chatgpt-review-same-chat.png`) ran in the same chat as the update, so it had the numbers from the conversation.
- Claude's first review ran before the update was confirmed, and said the playbook was empty (`claude-review-before-save.png`).

## Checks

- Tests run on the real Neon test databases. `test/skills.test.ts` covers: both skills listed and private; one company never receives another's playbook through `skills/list`, `skills/get` or `resources/read`; the digest changes with the text; a member is refused; an admin's text stays quoted.
- 336 tests in 22 files pass. Before the review fixes, a copy holding only the files to be committed also passed a clean install, typecheck and its 334 tests.
- Seen failing once and passing when run again: "Connection terminated unexpectedly" from Neon, in two tests of `isolation.test.ts`.
- Isolation between two companies was shown by tests, not by hand with a second live account.

## Second-AI review (ChatGPT, 7 December 2026)

It read the code from a zip and did not run the tests. It found no cross-company leak.

| Finding | What changed |
| --- | --- |
| Quoting cannot stop a model from following text | the playbook now says tool calls come only from the user's request and the skill's steps; the limit stays |
| The update tool sent the raw text back | it returns only the names of the changed fields |
| HTML inside the quotation was not escaped | escaped, with a test |
| Company B's `skills/list` was not checked | checked |

The screenshots were taken before these changes.

## Screenshots

| File | Shows |
| --- | --- |
| `claude.png` | both skills loaded, and the refresh of the changed playbook |
| `claude-playbook-skill.png`, `claude-review-skill.png` | each skill being loaded |
| `claude-review-before-save.png` | a review while the playbook was still empty |
| `chatgpt.png` | ChatGPT saying it cannot read the playbook |
| `chatgpt-playbook-confirm.png` | confirming the playbook update |
| `chatgpt-review-same-chat.png` | a review in the chat where the playbook was typed |

## Project defence

Not recorded yet.

## Done when

- Every company gets the same review skill and only its own playbook.
- Only an admin can change the playbook, and a change makes the client load the new version.
- A client without skill support still has working tools, and its support is written down here.

## Reflection (in my words)

- **What I learned:** a tool says what the model can do, and a skill says how to do the job. A server that knows who is calling can give each company its own skill.
- **What was hard and how I got past it:** the first review ran before the playbook was saved, and the ChatGPT one had the numbers from the chat, so neither proved anything. Running the review again in a new chat showed what each client really reads.
- **What I will learn next on my own:** how clients decide when to load a skill, and how to measure whether a skill improves the answers.
