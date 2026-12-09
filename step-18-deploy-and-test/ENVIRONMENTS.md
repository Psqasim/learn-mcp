# Environments (step 18)

Two Workers from one `wrangler.jsonc`. Nothing is shared between them.

| | Production | Staging |
| --- | --- | --- |
| Worker | `learn-mcp-step-18` | `learn-mcp-step-18-staging` |
| URL | `https://learn-mcp-step-18.psqasim2.workers.dev/mcp` | `https://learn-mcp-step-18-staging.psqasim2.workers.dev/mcp` |
| Deploy | `npm run deploy:production` (CI, after approval) | `npm run deploy:staging` (CI, on main) |
| Sign-in database (D1) | `learn-mcp-step-18-auth` | `learn-mcp-step-18-staging-auth` |
| Settings cache (KV) | `learn-mcp-step-18-settings` | `learn-mcp-step-18-staging-settings` |
| Queues | `learn-mcp-step-18-{events,order-imports,order-imports-dlq}` | `learn-mcp-step-18-staging-{events,order-imports,order-imports-dlq}` |
| Workflow | `learn-mcp-step-18-sales-report` | `learn-mcp-step-18-staging-sales-report` |
| Durable Objects | its own `UserState` namespace | its own `UserState` namespace |
| Rate-limit counters | namespace 1801 | namespace 1802 |
| Business data (Neon) | `neondb` + `stockroom_enterprise` | `stockroom_staging` + `stockroom_enterprise_staging` |
| Hyperdrive (caching off, role `stockroom_app`) | step 14's two configs | `learn-mcp-step-18-staging-db`, `learn-mcp-step-18-staging-enterprise-db` |
| Secrets | its own four | its own four |
| Google sign-in redirect | `/api/auth/callback/google` on the production URL | the same path on the staging URL |

## Why the Neon data is separated by database, not by branch

Neon's free plan allows 10 branches per project and all 10 are used by earlier steps that are still being graded. A second **database** on the same branch is separate data (its own tables, its own row-level security, its own Hyperdrive config), so a staging migration or a staging test can never touch a production row. The branch itself (and its compute) is shared; a paid project would give staging its own branch. Nothing in the code changes if it does: only the two Hyperdrive IDs.

## Secrets

Four per Worker, set with `wrangler secret put <NAME>` (add `--env staging` for staging), never in a file in the repo: `BETTER_AUTH_SECRET` (a different value in each environment, so a token from one is worthless in the other), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `REQUEST_STATE_KEY` (also different).

The pipeline's own secrets live in GitHub **Environments** (Settings, Environments), one set per environment: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`; staging also has `STAGING_APP_DATABASE_URL` (the connector role's string for the staging database, for the isolation check), and production has the variable `RELEASE_SIGNOFF_VERSION` (the sign-off of the manual pass, set by the reviewer before approving). The token should be an API token limited to this account's Workers, D1, KV, Queues and Hyperdrive, not the global key. The production environment has a required reviewer, which is the manual approval.

## Custom domain

Not used. A custom domain needs a domain the client owns, added to Cloudflare, and a `routes` entry with `custom_domain: true` in the production config. Both Workers run on `workers.dev`, and the issuer and token audience follow `BETTER_AUTH_URL`, so each environment's tokens work only on its own URL. When a domain is added, clients reconnect once, because a token's audience is the server's address.
