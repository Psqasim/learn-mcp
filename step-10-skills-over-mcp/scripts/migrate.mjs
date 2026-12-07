// npm run migrate          → the step-08 branch, for local work (.dev.vars)
// npm run migrate:step08   → the step-08 branch (.dev.vars.step08)
// npm run migrate:test     → the test databases on the step-08 branch
//                            (.dev.vars.test); npm test also does this, after a reset
//
// Every tenant database on the branch gets the same numbered migrations, in
// the same order: the shared database (DATABASE_URL) and the enterprise
// company's dedicated one (ENTERPRISE_DATABASE_URL). One schema everywhere is
// what lets the tools stay unaware of which tier they are talking to.
//
// Always the owner's connection strings: migrations change the schema, which
// the connector role stockroom_app is not allowed to do.
//
// Node reads the git-ignored file with --env-file, so no connection string
// appears on the command line or in the output: only the database's label.
import { applyMigrations } from "./migrations.mjs";

const TENANT_DATABASES = [
  ["shared", process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL],
  ["enterprise", process.env.ENTERPRISE_DATABASE_URL ?? process.env.TEST_ENTERPRISE_DATABASE_URL],
];

const found = TENANT_DATABASES.filter(([, url]) => url);
if (found.length === 0) {
  console.error(
    "No database URL is set. Put DATABASE_URL and ENTERPRISE_DATABASE_URL in the git-ignored env file this script was started with.",
  );
  process.exit(1);
}

for (const [label, url] of TENANT_DATABASES) {
  if (!url) {
    console.log(`${label}: no URL in this env file, skipped`);
    continue;
  }
  console.log(`${label}:`);
  try {
    await applyMigrations(url);
  } catch (error) {
    console.error(`${label}: ${error.message}`);
    process.exit(1);
  }
}
