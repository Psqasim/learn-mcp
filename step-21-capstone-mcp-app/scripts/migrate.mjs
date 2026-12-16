// npm run migrate       -> the live database (DATABASE_URL in .dev.vars)
// npm run migrate:test  -> the test database (TEST_DATABASE_URL in .dev.vars.test);
//                          npm test also does this, after a reset
//
// Always the owner's connection string: migrations change the schema, which
// the connector role stockroom_app is not allowed to do.
//
// Node reads the git-ignored file with --env-file, so no connection string
// appears on the command line or in the output.
import { applyMigrations } from "./migrations.mjs";

const url = process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL;
if (!url) {
  console.error("No database URL is set. Put DATABASE_URL (or TEST_DATABASE_URL) in the git-ignored env file this script was started with.");
  process.exit(1);
}
try {
  await applyMigrations(url);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
