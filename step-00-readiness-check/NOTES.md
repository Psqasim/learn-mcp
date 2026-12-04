# Step 00: Readiness Check, my notes

**Done when:** all seven checks pass and this file is committed, tagged `step-00-done` and pushed to my fork.

- **Date:** 2026-11-30
- **Fork:** https://github.com/Psqasim/learn-mcp (`upstream` is `panaversity/learn-mcp`)
- **Environment:** WSL Ubuntu 24.04, `/home/ps_qasim/hackathon/learn-mcp`, Claude Desktop **Code** tab (the fallback, because I'm not using a Claude project yet), Manual permission mode

## Tool versions

| Tool | Version |
| --- | --- |
| node | v24.22.3 |
| npm | 11.19.1 |
| git | 2.43.0 |
| wrangler (via npx) | 4.169.1 |

## Results

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Pass once I commit, tag `step-00-done` and push this file (`origin` = my fork, `upstream` = panaversity) | None needed |
| 2. The terminal | Pass. All four tools print a version, and the env-var test worked. I learned the reason with help: `export` sets a variable only for that terminal session, so a new window starts without it (it's the session, not the folder) | Field guide F0, Keys on your computer |
| 3. Reading TypeScript | Pass, on a second set of questions answered in my own words (`min(1)` rejects an empty SKU, `>=` gives `ok: true` for 5 of 5, and `encodeURIComponent` keeps characters like `/` and spaces from breaking the URL) | None needed |
| 4. HTTP, JSON and APIs | Pass. 200 means OK, `application/json` means the body is JSON, `default_branch` is `main`, and a missing repo gives 404. Bearer: the token proves who I am, and the server decides what I may do | None needed |
| 5. SQL basics | Pass. Result is `Karachi Foods \| 500`, because `WHERE` drops the 50 order before `GROUP BY`. PK is `customers.id`, FK is `orders.customer_id` pointing at it | None needed |
| 6. Keeping secrets safe | Pass. `.dev.vars` is ignored (lines 11 and 12, with `!` keeping `.dev.vars.example`), locally the Worker reads `.dev.vars`, in production `wrangler secret put NEON_URL`, and after a leak I rotate first | None needed |
| 7. Working with Claude | Pass (Code tab fallback). Claude planned first (plan mode), I approved each command in Manual mode, there were no commits by Claude, `build-mcp-server` shows in the `/` menu, and Claude's access answer matched my settings | None needed |

## Lessons and to-dos

- An instruction ("never commit") is not a permission. Keep Manual mode on, and turn off connectors the bootcamp doesn't need (Gmail, Canva, Hugging Face, computer use).
- Leave npm at 11 for now. Don't upgrade in the middle of the bootcamp.

## Reflection

- **What I learned:** how to set up my fork with `origin` and `upstream`, and that `export` only lasts for one terminal session. I also learned to work with Claude in plan mode and Manual mode, where I approve every command myself.
- **What was hard and how I got past it:** the TypeScript check. My first answers weren't clear, so I read the code again line by line and answered a second set of questions in my own words.
- **What I will learn next on my own:** how a remote MCP server works on Cloudflare Workers, before I build my first one in Step 01.
