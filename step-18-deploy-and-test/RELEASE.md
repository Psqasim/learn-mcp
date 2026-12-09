# Releasing (step 18)

A release goes: **branch, check, staging, approval, production, watch**. Nobody deploys production from a laptop.

## Before you merge

1. `npm run typecheck`, `npm run check:architecture` and `npm test` pass on your machine, and the **step-18** workflow's `check` job is green on the branch.
2. **Version.** Bump `version` in `package.json` and in `src/server.ts` (they report to clients). Patch for fixes, minor for a new tool, major when a tool name, input or output field is removed or renamed.
3. **Changelog.** Add a line to the table at the bottom of this file: date, version, what changed, what a client may notice.
4. **Breaking a tool?** Keep the old field or name for at least one release and say so in the changelog. Saved prompts and client code read the old name.
5. **Schema change in Neon?** Migrations are run from your machine with the owner string, staging first:
   `npm run migrate:staging`, then test staging, then run the same migration against production (`npm run migrate` with the production `.dev.vars`). A migration must work with the *previous* release still running, because the rollback below leaves the database as it is: add columns and tables first, remove them one release later.

## The pipeline

1. Merge to `main`. The `staging` job applies D1 migrations, deploys staging, smoke-tests it (`npm run smoke`), and runs the tool-choice evals if an Anthropic key and eval token are set (below 90 percent passes nothing further).
2. On staging, do the part of [TEST-PLAN.md](TEST-PLAN.md) that matches the change (the whole plan for a major or minor release), including the two-company isolation check.
3. In GitHub, **Actions**, open the run, press **Review deployments**, tick *production* and **Approve**. The `production` job applies D1 migrations, deploys, and smoke-tests.
4. Gradual rollout is not used: Workers deploys are instant, and the audience is small. For a risky change, do the staged check in step 2 on staging with real clients and approve only after.

## After the release: watch for an hour

In the Cloudflare dashboard, **Workers & Pages, learn-mcp-step-18** (see [OBSERVABILITY.md](OBSERVABILITY.md)):

- **Metrics:** the error rate stays near 0, CPU time and wall time stay near their usual values (CPU about 24 ms median).
- **Logs:** filter `result != ok`. A new `errorType` that was not there before is a regression. Check `mcp_request` lines with status 401 or 500.
- **Traces:** open one `tool …` trace for a read and one for a write; the database spans should look as before.
- **Clients:** run the two-minute check in TEST-PLAN.md (one read, one widget, one confirmed write) in Claude and in ChatGPT.

If any of these is wrong, **roll back first, then investigate**.

## Rollback

Production goes back to the previous version in one command, with no build and no pipeline:

```bash
npx wrangler deployments list
```

```bash
npx wrangler rollback --message "why"
```

`rollback` with no ID returns to the version before the current one; pass a version ID (from `deployments list`) to pick another. It changes the code, not the data and not the secrets: the D1 and Neon schemas stay as they are (see the migration rule above). Then fix the bug on a branch and release it through the pipeline. Staging can be rolled back the same way with `--env staging`.

A rollback does not touch Durable Object storage or in-flight queue messages and Workflow runs. Those keep running against the older code, which is why a message format only ever grows new optional fields.

## Practice rollback

Recorded in `NOTES.md`: deploy a harmless change to staging (a version bump), roll staging back, confirm with `deployments list` and `npm run smoke`, then deploy again.

## Changelog

| Date | Version | Change | Client impact |
| --- | --- | --- | --- |
| 2026-12-09 | 0.18.0 | First release from the pipeline: staging and production environments | None: same tools and screens as step 17 |
