# Architecture

The shape every change must stay inside. `scripts/check-architecture.sh` fails a change that crosses one of these, and CI runs it on every push.

## The path of a request

`src/index.ts` verifies the token → `src/tenant.ts` decides who and which company → `src/server.ts` builds a server for that caller → `src/guard.ts` wraps every tool → data is read through `forTenant` in `src/db.ts`.

## Boundaries

| Rule | Boundary | Why |
| --- | --- | --- |
| R1 | Only `src/db.ts` imports the database driver (types are fine anywhere) | One place connects, so one place can be reviewed |
| R2 | Only `src/db.ts` opens a transaction or sets the tenant | Row-level security depends on `set_config` being right every time |
| R3 | Only `src/db.ts` connects; everyone else uses `forTenant` | A query without a company would see nothing, or worse |
| R4 | Only `src/settings.ts` touches the KV cache | Its keys are built with `tenantKey` |
| R5 | A Durable Object is named only by `tenantObjectName` | A name from tool input could reach another user's state |
| R6 | Sign-in secrets are read only by `src/auth.ts` | Fewer places a secret can leak from |
| R7 | The confirmation key is read only by `src/confirm.ts` | The same |
| R8 | No input schema takes a company or user id | The caller comes from the token. The queue and Workflow envelopes in `imports.ts`, `event-delivery.ts` and `report-workflow.ts` are excepted: the server writes them, and each handler re-checks membership |
| R9 | Widgets never import the server or the database driver | A widget runs in the user's browser |

## Changing a rule

An agent may propose a change to a rule. A rule and the code it governs are never changed in one commit.

## What the check cannot see

It is a text search. An alias, a re-export, a name built from strings or a violation inside an allowed file gets past it. The tests (`test/tenancy/`, `isolation`, `query-check`, `connector-role`) check what the code does at run time.
