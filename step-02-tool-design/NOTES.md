# Step 02: Designing Good Tools, my notes

**Live MCP URL:** https://learn-mcp-step-02.psqasim.workers.dev/mcp

**Done when:** all four notes tools work with Cloudflare KV, Claude and ChatGPT correctly select the right tools, and the good vs bad tool design comparison is tested successfully.

## What it is

The Step 01 server, copied and turned into Stockroom's account notes for sales reps. The Worker `learn-mcp-step-02` serves four tools at `/mcp`, and the notes live in a Workers KV namespace bound as `NOTES`, never in the Worker's memory.

| Tool | Input | Annotations |
| --- | --- | --- |
| `list_notes` | `account` (optional, not case-sensitive), `limit` (1–50, default 20) | read-only, idempotent |
| `get_note` | `id` (UUID) | read-only, idempotent |
| `create_note` | `account` (1–100), `text` (1–2,000) | writes, not idempotent |
| `delete_note` | `id` (UUID) | destructive, idempotent |

Every tool returns a short text summary plus structured content, and every failure is an `isError` result that names the next step. Files: `src/notes.ts` (KV helpers), `src/server.ts` (tools), `src/bad-design.ts` (the bad example, never deployed).

## Run, test and deploy

Run every command from `step-02-tool-design/`.

```bash
npm install          # once
npm run dev          # local server at http://localhost:8787/mcp, with a local KV
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime, with a separate KV per test
npm run deploy       # uses the real KV namespace in wrangler.jsonc
```

The KV namespace was created once with `npx wrangler kv namespace create NOTES`; its id is in `wrangler.jsonc` (an id, not a secret).

## Results

- **Tests:** 10 of 10 pass: 6 for the notes tools (annotations, a create, get, list and delete round trip, the account filter and limit, recoverable errors, input rejection, 20 concurrent creates) and 4 for bad vs good.
- **Typecheck:** clean. **Secrets:** none in the code.
- **Inspector (local):** 4 tools with the right badges; create, filtered list, get and delete all worked.
- **Live:** `tools/list` returns HTTP 200 with the four tools; only `delete_note` is destructive.
- **Tool selection:** in Claude (`claude.png`) and ChatGPT (`chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`) the model picked `create_note`, `list_notes`, `get_note` and `delete_note` for the matching requests.
- **Grades (end-of-step review):** correctness 9.6, security 9.3, clarity 9.6.

## Known gaps

- **No sign-in yet (security 9.3).** Anyone with the URL can read, create and delete notes on the live server, so it holds test data only. Sign-in arrives in Step 04.
- **Delete confirmation depends on the host.** `destructiveHint` is only a hint: ChatGPT asked before creating and deleting, while Claude deleted without asking, following my connector's permission setting. A server-side confirmation (elicitation) comes in Step 16.
- **KV is eventually consistent.** A change can take up to a minute to reach other regions, and `list_notes` reads every key on each call. Fine for a notes demo; business data moves to Postgres in Step 05.

## Not verified

- Claude was tested on claude.ai (web), not in the Claude Desktop app.
- The "What time is it in Karachi?" check (no notes tool should be called) was not captured in a screenshot.

## Bad vs good tool design

`src/bad-design.ts` holds a deliberately bad version of `create_note`, called `save`. It is never registered on the live server; `test/bad-vs-good.test.ts` runs both versions side by side.

| Part | Bad (`save`) | Good (`create_note`) | Why the good one gets called correctly more often |
| --- | --- | --- | --- |
| Name | `save` | `create_note` | The model picks tools by name first. `save` could mean anything; `create_note` says the object and the action. |
| Description | None | What it saves, an example, that it returns the new id, and that it never edits an existing note | The description is the only "manual" the model reads. Without one it guesses, and calls the tool for unrelated requests or misses it for real ones. |
| Input schema | `data: any` | `account` (1–100) and `text` (1–2,000), both required, each with a description | A tight schema shows the model exactly what to send, and blocks bad calls before they reach storage. The test shows `save` accepting `{ account: "", text: 12345 }` while `create_note` rejects it. |
| Annotations | None | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false` | With no hints the host must assume the worst. With them it knows this tool writes but destroys nothing, and that a retry would save a second note. |
| Errors | `throw new Error("bad input")` | `isError` results that name the next step ("Call list_notes to see the valid ids") | An opaque error is a dead end. A message that names the fix lets the model recover by itself. |
| Return value | `"ok"` | The new note, including its id, as text and structured content | Without an id the model can't read, cite or delete what it just saved. |
| Storage | Timestamp key, no metadata | Random UUID key, summary in KV metadata | Timestamp keys can collide. The test shows that a note saved by `save` never appears in `list_notes`. |

**Tested:** `test/bad-vs-good.test.ts` (4 tests) checks that the bad tool has no description or annotations, saves garbage and returns no id, hides its note from `list_notes`, and fails with an opaque error, while the good tools do the opposite.

## What I learned

- **The description is the tool's only manual.** The model never reads the code, so the name, description and schema decide whether it picks the right tool.
- **Annotations are hints, not locks.** Each host decides how to use them, which is why a real server must confirm destructive actions itself (Step 16).
- **Memory is not storage on Workers.** Many copies of the Worker run and restart at any time, so data that must last goes in a shared store like KV.
- **Bad design can lose data, not just look messy.** The bad `save` tool stored a note that `list_notes` could never find.
- **Answer Wrangler's prompts carefully.** Saying "yes" to "add it on your behalf" and then cancelling left the config unchanged; the namespace itself was created only once, so nothing was duplicated.
- **Tests use their own KV.** The Workers test plugin gives each test a separate local store, so tests never touch the real notes.

## Reflection

- **What I learned:** the model only sees a tool's name, description and schema, so they decide whether it picks the right tool. I also learned to keep data in KV, because a Worker's memory doesn't last.
- **What was hard and how I got past it:** creating the KV namespace. Wrangler asked to edit my config for me and I got confused, so I checked the config and the namespace list to make sure nothing was duplicated.
- **What I will learn next on my own:** the other two MCP primitives, resources and prompts, and when to use them instead of a tool.
