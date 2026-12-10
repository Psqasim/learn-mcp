# What is tested, and by what

All tests run in the Workers runtime against two real Postgres test databases. On a developer's machine these are the Neon test databases. CI runs the tests and the architecture check on every push, on a throwaway Postgres with pgvector inside the job, with the same migrations, connector role and row-level security (`.github/workflows/step-17.yml`).

| Part of the server | Tests |
| --- | --- |
| Sign-in, tokens, scopes | `auth`, `security`, `cimd-fetch` |
| Reading tools | `sales`, `orders`, `search`, `embedding`, `data-matrix` |
| Writing tools and confirmations | `create-order`, `draft`, `security`, `policy-documents`, `policy-limit` |
| Companies and members | `tenancy/` (including `cross-tenant`), `isolation`, `connector-role`, `query-check` |
| Resources, prompts, skills | `auth`, `skills` |
| Widgets | `widgets`, `order-form` |
| Durable Object (`UserState`) | `draft` |
| Queue consumers | `imports`, `events` |
| Workflow | `reports` |
| Tasks | `tasks` |
| Events | `events` |
| Logs | `observability` |
| Eval set and grading | `evals`, `retrieval-eval` |

## What each kind catches that the others don't

| Kind | Catches | Misses |
| --- | --- | --- |
| Unit | a wrong calculation or parser, in milliseconds | wiring, permissions, SQL |
| Integration over MCP | wiring, schemas, roles, one company seeing another's rows | what a model chooses |
| Evals | a reworded description that makes the model pick the wrong tool or widget | bugs in the code behind a tool |
| Architecture check | a new path around a boundary, before it has a bug | anything it can't find by searching text |
