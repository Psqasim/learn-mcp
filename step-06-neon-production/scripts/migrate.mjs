// npm run migrate          → the step-06-dev branch (DATABASE_URL in .dev.vars)
// npm run migrate:step06   → the step-06 branch (DATABASE_URL in .dev.vars.step06)
// npm run migrate:test     → the step-06-test branch (TEST_DATABASE_URL in .dev.vars.test);
//                            npm test also does this, after a reset
//
// Always the owner's connection string: migrations change the schema, which
// the connector role stockroom_app is not allowed to do.
//
// Node reads the git-ignored file with --env-file, so the connection string
// never appears on the command line or in the output.
import { applyMigrations } from "./migrations.mjs";

const connectionString = process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set. Put it in the git-ignored env file this script was started with.");
  process.exit(1);
}

try {
  await applyMigrations(connectionString);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
