// npm run migrate          → the dev branch (DATABASE_URL in .dev.vars)
// npm run migrate:step05   → the step-05 branch (DATABASE_URL in .dev.vars.step05)
//
// Node reads the git-ignored file with --env-file, so the connection string
// never appears on the command line or in the output.
import { applyMigrations } from "./migrations.mjs";

const connectionString = process.env.DATABASE_URL;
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
