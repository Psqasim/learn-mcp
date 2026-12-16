# Releasing Stockroom Inventory

A release goes: **check, staging, sign-off, approval, production, watch**.

## Environments

| | Staging | Production |
| --- | --- | --- |
| Worker | `learn-mcp-step-21-staging` | `learn-mcp-step-21` |
| Sign-in database (D1) | `learn-mcp-step-21-staging-auth` | `learn-mcp-step-21-auth` |
| Neon database | `inventory_staging` | `neondb` |
| Hyperdrive, KV, Durable Objects, secrets | its own | its own |
| Stripe | none, upgrade links off | test mode |

## Before a release

1. `npm run typecheck`, `npm run check:architecture` and `npm test` pass, and the `step-21` workflow is green.
2. Raise `version` in `package.json` and `src/server.ts`, and add a line to the changelog below.
3. If a Neon migration is new: run `npm run migrate:staging`, test staging, then `npm run migrate`. A migration must still work with the previous release, because a rollback does not undo it.

## The pipeline

1. GitHub, **Actions**, `step-21-release`, **Run workflow** on `main`.
2. After the `staging` job passes, try staging by hand in Claude: one read, one screen, one confirmed write, and as a second company check that nothing of the first is visible.
3. Sign off: **Settings, Environments, production**, set `RELEASE_SIGNOFF_VERSION` to the version in `package.json`, and `RELEASE_NEON_MIGRATION` to the newest file name in `db/migrations/` once `npm run migrate` has run it on production. The production job stops if either is missing or old.
4. Approve the `production` job with **Review deployments**.

## Watch for an hour

In the Cloudflare dashboard (see [OBSERVABILITY.md](OBSERVABILITY.md)): the error rate stays near zero, no new `errorType` appears in the logs, and one read and one confirmed write work in Claude and ChatGPT. If not, roll back first and investigate afterwards.

## Rollback

List the deployments and note the version ID that ran before:

```bash
npx cf workers deployments list --worker learn-mcp-step-21
```

Send all traffic back to it:

```bash
npx cf workers deployments create --worker learn-mcp-step-21 --strategy percentage --versions '[{"version_id":"PREVIOUS-VERSION-ID","percentage":100}]'
```

This changes the code only. The D1 and Neon schemas, the secrets and the Durable Object storage stay as they are. Then fix the fault and release it through the pipeline.

## Changelog

| Date | Version | Change | What a client notices |
| --- | --- | --- | --- |
| 2026-12-12 | 0.21.0 | First deployment of Stockroom Inventory, by hand | a new server |
| 2026-12-16 | 0.21.0 | First release through the pipeline: staging, sign-off, approval, production | nothing: the same tools and screens |
| 2026-12-17 | 0.21.1 | Review fixes: a large order needs the typed amount on clients without forms too; the webhook body is limited while it is read; the release checks the Neon migration record | approving a large order always asks for the amount |
