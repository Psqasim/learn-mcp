# Step 03: Resources and Prompts, my notes

**Live MCP URL:** https://learn-mcp-step-03.psqasim.workers.dev/mcp

**Done when:** all notes are available as `note://{id}` resources, the `summarize_notes` prompt works, and both are tested successfully in Claude and in ChatGPT or the MCP Inspector.

## What it is

The Step 02 notes server, copied and extended with the other two MCP primitives. The Worker `learn-mcp-step-03` serves, at `/mcp`:

- **4 tools** (unchanged from Step 02): `list_notes`, `get_note`, `create_note`, `delete_note`.
- **1 resource template**, `note://{id}`: `resources/list` lists the 100 newest notes, and `resources/read` returns one note as plain text (`Account`, `Created`, then the note).
- **1 prompt**, `summarize_notes`, with an optional `account` argument. It builds a message asking the model to summarize the last seven days of notes with the notes tools and resources.
- **A list-changed notification**: after a note is created or deleted, the server sends `notifications/resources/list_changed`.

The notes live in their own KV namespace, `NOTES-step-03` (bound as `NOTES`), so this step never touches Step 02's live data. All three primitives read the same KV helpers in `src/notes.ts`, so they always agree.

## Run, test and deploy

Run every command from `step-03-resources-and-prompts/`.

```bash
npm install          # once
npm run dev          # local server at http://localhost:8787/mcp, with a local KV
npm run typecheck    # wrangler types && tsc
npm test             # Vitest in the Workers runtime, with a separate KV per test
npm run deploy       # uses the NOTES-step-03 namespace in wrangler.jsonc
```

## Results

- **Tests:** 16 of 16 pass. That is the 10 from Step 02, plus 6 new ones in `test/resources-and-prompts.test.ts`:
  - the resource template is advertised;
  - a note created with a tool shows in `resources/list`, reads back with `resources/read`, and disappears after `delete_note`;
  - an unknown or malformed `note://` URI returns a not-found error that names the next step;
  - the prompt is listed with one optional `account` argument;
  - the prompt's message points the model at the notes tools and resources, with and without an account;
  - the list-changed "doorbell" rings after a real create or delete, and not after a failed delete.
- **Typecheck:** clean. **Secrets:** none in the code or the screenshots (the Inspector token was cropped out).
- **Live:** `tools/list`, `resources/templates/list` and `prompts/list` all return HTTP 200 on the deployed Worker.
- **MCP Inspector, local** (`inspector-resource.png`):
  - the `note://{id}` template listed;
  - a note read as `text/plain`;
  - `note://ss` returned the not-found error;
  - `summarize_notes` built its message.
- **Claude (claude.ai):**
  - the prompt appears under **+ → Plugins → learn-mcp-step-03** (`claude.png`);
  - it asks for the account (`claude-2.png`);
  - Claude then called `list_notes` for Karachi Foods (`claude-3.png`) and wrote the weekly summary with the follow-up due date (`claude-4.png`);
  - `create_note` asked for approval first (`claude-5.png`).
- **ChatGPT:**
  - "Summarize this week's notes for Karachi Foods" ran through the notes tools and returned the right note and follow-up (`chatgpt.png`);
  - ChatGPT showed no menu for MCP resources or prompts, so it used the tools only.
- **Grades (end-of-step review):** correctness 9.6, security 9.2, clarity 9.6.

## Tool, resource or prompt?

The three MCP primitives differ in **who decides to use them**: the model picks tools, the app or the user picks resources to attach, and the user picks prompts.

| Feature | Primitive | Who picks it | Why this primitive | Should it move? |
| --- | --- | --- | --- | --- |
| `list_notes` | Tool | The model | The model needs to search notes by account on its own, in the middle of a task. | No. |
| `get_note` | Tool | The model | The model reads a note in full when a preview isn't enough. Clients that don't show resources still need this. | No. It overlaps with the `note://{id}` resource on purpose, because tools work in every client. |
| `create_note` | Tool | The model | It writes data. Resources and prompts must never change anything. | No. |
| `delete_note` | Tool | The model | It destroys data, so it must be a tool with `destructiveHint`. A server-side confirmation comes in Step 16. | No. |
| `note://{id}` | Resource (template) | The app or the user | A rep chooses a note and attaches it to the chat on purpose, instead of hoping the model fetches it. | No. Resource support varies by client, which is why `get_note` stays. |
| `summarize_notes` | Prompt | The user | A manager runs the same weekly request again and again, so it is a ready-made message picked from a menu. | Later. In Step 10 a skill would do this job better (see below). |

The README asks for a `tag` argument on `summarize_notes`. Our notes are grouped by customer account and have no tags, so the optional argument is `account`.

## Why prompts are rarely used, and how a skill differs

MCP prompts are still in the 2026-07-28 spec and are not deprecated, but few servers ship them today:

- **The user has to find and pick them.** A prompt only runs when a person opens a slash or attach menu and chooses it. Most people never open those menus, and the model can't use a prompt by itself.
- **Clients show them differently, or not at all.** Each host decides how prompts look, so the same prompt can be a slash command in one client and missing in another.
- **They hold a message, not know-how.** A prompt is a fixed message template. It can't carry reference files or steps that the model loads only when needed.

A **skill served over MCP** (Step 10) is a better fit for reusable procedures:

| | Prompt | Skill over MCP |
| --- | --- | --- |
| Who picks it | The user, from a menu | The model, when the task matches the skill's description |
| When it loads | Only when the user runs it | Its short description is always visible; the full instructions load only when needed |
| Across clients | Depends on each client's prompt UI | Served as `skill://` resources that the model reads, so it relies on the more widely supported resource path |

That is why this step keeps one small prompt, and Step 10 moves reusable procedures into skills.

## How the list-changed notification works

After `create_note` or `delete_note` succeeds, the server calls `handler.notify.resourcesChanged()`, which sends `notifications/resources/list_changed`. The handler's event bus lives in the memory of one copy of the Worker, so the message only reaches clients that hold an open `subscriptions/listen` stream on that same copy. Other clients see the change the next time they call `resources/list`, which always reads KV. That is fine for this step: the notification only speeds things up, and the data stays correct without it. Reaching every copy would need a shared pub/sub bus, which this step doesn't need.

## Known gaps

- **Claude doesn't list template resources yet.** Claude's attach menu showed the `summarize_notes` prompt but none of the `note://` notes, even after the connector was reconnected. The server does return them: the tests, the live check and the Inspector all show them. The resource is proven with the Inspector (`inspector-resource.png`), which the checklist allows.
- **ChatGPT shows tools only.** It has no menu for MCP resources or prompts today, so the same summary works there only through the tools.
- **No sign-in yet (security 9.2).** As in Step 02, anyone with the URL can read, create and delete notes, and read every note as a resource. The live server holds test data only. Sign-in arrives in Step 04.
- **`resources/list` returns the 100 newest notes, with no pagination cursor.** This is fine for a demo; a real list would page with `nextCursor`.
- **The notification is best effort.** It only reaches clients listening on the same copy of the Worker (see above). Claude and the Inspector didn't refresh by themselves; both needed a manual reload.

## Not verified

- Claude Desktop (only claude.ai was tested).
- A client actually receiving `notifications/resources/list_changed`. It is tested at the server's "doorbell", not end to end through a `subscriptions/listen` stream.

## What I learned

- **The three primitives differ in who chooses.** The model picks tools, the user or app attaches resources, and the user picks prompts. The same data can be reached all three ways.
- **Server support isn't client support.** The server served resources correctly, but Claude's menu didn't show them, and ChatGPT shows only tools. That is why `get_note` stays as a tool.
- **A prompt does no work itself.** It only writes a good message; the model then does the work with tools that are already tested.
- **Read the installed SDK, not old examples.** The skill's reference shows the SDK v1 API. The installed v2 types showed the real `ResourceTemplate`, `registerPrompt` and `handler.notify`, and that "resource not found" is `-32602` on the wire, not the older `-32002`.
- **Stateless servers can't push to everyone.** Notifications live in one Worker copy's memory, so clients must be able to re-read the list.
- **Screenshots can leak secrets.** The Inspector URL carries a session token, and Paint left `.TMP` backups of the uncropped image. Check `git status` before committing.

## Reflection

- **What I learned:** the difference between tools, resources and prompts: the model picks tools, the user or app attaches resources, and the user picks prompts.
- **What was hard and how I got past it:** Claude didn't show my resources in its menu and ChatGPT shows only tools, so it looked broken. I tested the server with the MCP Inspector, saw it worked, and kept `get_note` as a tool.
- **What I will learn next on my own:** sign-in with OAuth, so each user only sees their own notes (Step 04).
