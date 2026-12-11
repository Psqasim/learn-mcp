# Where to look when something breaks

Everything is in the Cloudflare dashboard, under **Workers & Pages → learn-mcp-step-20**.

| Question | Look at | How |
| --- | --- | --- |
| Did the request arrive? | **Logs** | filter `event = mcp_request`; `status` 401 is sign-in, 403 scope or membership, 413 too large, 429 too fast |
| What did a tool do? | **Logs** | `event = tool_call`; `result` is ok, asked, refused or error |
| Who did what, for one company? | **Logs**, or `list_audit_log` | filter `org`, then `user` |
| Everything from one request | **Logs** | filter `requestId`; queue messages and Workflow runs carry the same one |
| Why was it slow? | **Traces** | open the request: `tool <name>` → `db.transaction` → queue or workflow spans |
| Did background work run? | **Logs** | `event = queue_batch`; failures say "Import message" or "Event message" |
| A report is stuck | **Workflows → learn-mcp-step-20-sales-report** | the instance id is the report id |
| Imports or events piling up | **Queues** | backlog, and the dead-letter queue `-order-imports-dlq` |
| Is it healthy overall? | **Metrics** | requests, errors, CPU time |

While you reproduce a problem, watch live logs in the Cloudflare dashboard: **Workers & Pages → learn-mcp-step-20 → Logs → Live**.

## What a log line holds

| Event | Fields |
| --- | --- |
| `mcp_request` | method, name, status, durationMs, org, user, requestId |
| `tool_call` | tool, org, user, requestId, durationMs, result, errorType |
| `queue_batch` | queue, messages, durationMs |

Never an argument, a result, a name, an email, a token or a secret. `errorType` is the error's class, not its message. Failure lines written with `console.error` follow the same rule: `errorClass()` in `src/observe.ts` keeps the class and the short error code and drops the message. `test/observability.test.ts` checks this.

## Limits

- Workers advance the clock only after I/O, so `durationMs` counts waiting, not CPU.
- Every request is sampled here. A busy server would sample a share.
- The audit log in Postgres is the record to keep; Workers Logs are kept for a few days.

## Evals

`npm run evals` needs an Anthropic API key and an access token for the deployed server. To get a token, connect the MCP Inspector to the `/mcp` URL, sign in, and copy the access token it received. Put both in the git-ignored `.dev.vars` and never paste them anywhere else. Without API credits, fill in `evals/manual-results.md` by hand.
