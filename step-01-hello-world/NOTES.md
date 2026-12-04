# Step 01: Hello World, my notes

**Live MCP URL:** https://learn-mcp-step-01.psqasim.workers.dev/mcp

**Done when:** my Worker `learn-mcp-step-01` is deployed on Cloudflare, its `/mcp` URL works in both Claude and ChatGPT, I have a screenshot of a working `greet` tool call from each (`claude.png` and `chatgpt.png`), the tests pass, no secret is committed, NOTES.md shows the `/mcp` URL, and the work is committed, tagged `step-01-done` and pushed.

## What it is

A stateless remote MCP server on Cloudflare Workers. `src/index.ts` creates Cloudflare's `createMcpHandler` once and serves `/mcp`; for every request the handler calls `createServer()` in `src/server.ts`, which builds a fresh `McpServer` (MCP SDK v2) with two read-only tools:

| Tool | Input | Returns |
| --- | --- | --- |
| `greet` | `name` (required, 1 to 100 characters) | `Hello, <name>!` as text, plus `{ greeting }` |
| `get_time` | `timezone` (optional IANA name, default UTC) | readable time as text, plus `{ timezone, local, iso }`; an unknown zone gives a recoverable `isError` |

## Run, test and deploy

Run every command from `step-01-hello-world/`.

```bash
npm install          # once
npm run dev          # local server at http://localhost:8787/mcp
npm run typecheck    # wrangler types && tsc (type-check only, no output files)
npm test             # Vitest inside the Workers runtime
npm run deploy       # needs `npx wrangler login` first; I run both myself
```

To inspect it locally: run `npx @modelcontextprotocol/inspector`, add a server with transport **Streamable HTTP** and URL `http://localhost:8787/mcp`, connect, then list and call the tools.

## Results

- **Tests:** 5 of 5 pass. They check `tools/list`, 20 concurrent `greet` calls that each get their own name (the server keeps no state), the UTC default, the rejection of an empty name, and the friendly error for `Mars/Base`.
- **Typecheck:** clean (exit code 0). **`npm audit`:** 0 vulnerabilities.
- **Live:** `tools/list` on the deployed URL returns HTTP 200 with both tools.
- **Clients:** `greet` was called in Claude (`claude.png`) and in ChatGPT (`chatgpt.png`, which also shows `get_time` returning its `{ timezone, local, iso }` output).
- **Grades (end-of-step review):** correctness 9.8, security 9.5, clarity 9.6. No auth and open CORS are expected for Step 01; sign-in arrives in Step 04.

## Not verified

- I tested Claude on claude.ai (web), not in the Claude Desktop app.
- `wrangler tail` (live server logs) was not used, so the ChatGPT tool calls are proven by the tool's exact output shape, not by server logs.

## What I learned

- **Stateless means a fresh server per request.** The handler is made once; the `McpServer` is made inside the factory. A shared server could mix up concurrent requests and, once there are users and companies, leak one company's data to another.
- **The 2026-07-28 protocol has no handshake.** Every request carries the protocol version, client info and capabilities in `_meta`, and the `Mcp-Method` (and, for a tool call, `Mcp-Name`) header must agree with the body. A mismatch gives HTTP 400. The Inspector still connects in the older "legacy" style, which the handler also accepts.
- **Check peer dependencies before installing.** The newest Vitest (5) didn't fit the Workers test pool, and the pool itself turned out to be deprecated (renamed to `@cloudflare/vitest-plugin`). Switching took `npm audit` from 6 high findings to 0.
- **npm now holds back install scripts** until approved. None were needed here, so I approved none.
- **The workers.dev subdomain (`psqasim`) is account-wide.** Every later step's URL uses it, and changing it would break them.
- **A model doesn't always call the tool.** ChatGPT's first answer added its own words, and one answer came from its own knowledge. Asking for the tool's exact output, and checking its shape, proves the call.
- **Run `wrangler login` once.** Two logins at the same time crashed one of them.
- **Crop IDs and tokens out of screenshots** before they go into my public fork.

## Reflection

- **What I learned:** how to deploy my first MCP server on Cloudflare Workers and connect it to Claude and ChatGPT, and that a stateless server makes a fresh `McpServer` for every request.
- **What was hard and how I got past it:** the test setup. The newest Vitest didn't work with the Workers test pool, and the pool itself was renamed, so I checked the peer dependencies and switched to `@cloudflare/vitest-plugin`.
- **What I will learn next on my own:** how to write tool names and descriptions that a model picks correctly, for Step 02.
