import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The test database's connection strings come from the git-ignored file
// .dev.vars.test, never from the code or the repo. One database on the Neon
// project stockroom-inventory, beside (never the same as) the live neondb;
// test/global-setup.ts refuses any database whose name doesn't end in "_test":
//   TEST_DATABASE_URL       owner, test database (inventory_test)
//   TEST_APP_DATABASE_URL   connector stockroom_app, same database
// The owner string lets the global setup reset, migrate and seed; the connector
// string is what the Worker uses, as in production.
function readTestVar(name: string): string | undefined {
  // CI sets them as environment variables instead (its own throwaway Postgres).
  if (process.env[name]) return process.env[name];
  try {
    const line = readFileSync(".dev.vars.test", "utf8")
      .split(/\r?\n/)
      .find((l) => l.startsWith(`${name}=`));
    return line?.slice(name.length + 1).trim().replace(/^["']|["']$/g, "");
  } catch {
    return undefined;
  }
}

const testDatabaseUrl = readTestVar("TEST_DATABASE_URL");
const testAppDatabaseUrl = readTestVar("TEST_APP_DATABASE_URL");
// The global setup (in Node) reads these from here.
if (testDatabaseUrl) process.env.TEST_DATABASE_URL = testDatabaseUrl;
if (testAppDatabaseUrl) process.env.TEST_APP_DATABASE_URL = testAppDatabaseUrl;
// The Hyperdrive binding in tests: like cf dev, it connects straight to the
// database with a local connection string (no pool, no cache), here as the
// connector role, so tests see exactly what the deployed Worker sees. Setting
// it here also overrides the value cf would read from .env, so a test can
// never reach the live database.
if (testAppDatabaseUrl) process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = testAppDatabaseUrl;

// Run the tests inside the real Workers runtime (workerd, via Miniflare),
// using the same cloudflare.config.ts that `cf dev` and `cf deploy` use.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      // Nothing in this server needs Cloudflare's network, so tests and CI need no login.
      remoteBindings: false,
      miniflare: {
        bindings: {
          // Fake Stripe values: tests never call Stripe (fetch is stubbed).
          STRIPE_SECRET_KEY: "sk_test_not_a_real_key",
          STRIPE_WEBHOOK_SECRET: "whsec_test_not_a_real_secret",
          // Fake, test-only values for the auth secrets: tests never call Google.
          BETTER_AUTH_URL: "http://localhost:8787",
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
          GOOGLE_CLIENT_ID: "test-google-client-id",
          GOOGLE_CLIENT_SECRET: "test-google-client-secret",
          REQUEST_STATE_KEY: "test-only-state-key-0123456789abcdef0123456789",
          // TEST ONLY, and only the test branch: the owner role, which has
          // BYPASSRLS. test/query-check.test.ts runs every tool query as this
          // role to catch a query that forgot its own org_id filter, the one
          // bug row-level security hides. The deployed Worker has no such value.
          TEST_OWNER_DATABASE_URL: testDatabaseUrl ?? "",
          // The same D1 migrations cf applies, so tests use the real auth schema.
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
        // The real test database, as the connector role.
        hyperdrives: { HYPERDRIVE: testAppDatabaseUrl ?? "" },
      },
    })),
  ],
  test: {
    // Tests use the real Neon test databases, and every tool call opens
    // its own connection. With 14 files at once, the free plan's small
    // compute dropped connections ("Connection terminated unexpectedly").
    // One file at a time: slower (about 5 minutes) but reliable.
    fileParallelism: false,
    // Tests talk to a real Neon branch over the network, one new connection
    // per tool call, so a test that loops over ten questions needs more than
    // the default 5 seconds.
    testTimeout: 20_000,
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
