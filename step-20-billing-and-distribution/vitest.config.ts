import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The test database's connection strings come from the git-ignored file
// .dev.vars.test, never from the code or the repo. Two roles and two test
// tenant databases on the Neon `step-08` branch, beside (never the same as)
// the live neondb and stockroom_enterprise; test/global-setup.ts refuses any
// database whose name doesn't end in "_test":
//   TEST_DATABASE_URL                  owner, shared test database (stockroom_test)
//   TEST_ENTERPRISE_DATABASE_URL       owner, dedicated test database (stockroom_enterprise_test)
//   TEST_APP_DATABASE_URL              connector stockroom_app, shared database
//   TEST_ENTERPRISE_APP_DATABASE_URL   connector stockroom_app, dedicated database
// The owner strings let the global setup reset, migrate and seed; the
// connector strings are what the Worker uses, as in production.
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
const testEnterpriseDatabaseUrl = readTestVar("TEST_ENTERPRISE_DATABASE_URL");
const testEnterpriseAppDatabaseUrl = readTestVar("TEST_ENTERPRISE_APP_DATABASE_URL");
// The global setup (in Node) reads these from here.
if (testDatabaseUrl) process.env.TEST_DATABASE_URL = testDatabaseUrl;
if (testAppDatabaseUrl) process.env.TEST_APP_DATABASE_URL = testAppDatabaseUrl;
if (testEnterpriseDatabaseUrl) process.env.TEST_ENTERPRISE_DATABASE_URL = testEnterpriseDatabaseUrl;
if (testEnterpriseAppDatabaseUrl) process.env.TEST_ENTERPRISE_APP_DATABASE_URL = testEnterpriseAppDatabaseUrl;
// The Hyperdrive bindings in tests: like cf dev, they connect straight
// to the database with a local connection string (no pool, no cache), here as
// the connector role, so tests see exactly what the deployed Worker sees.
// Setting them here also overrides the values cf would read from .env,
// so a test can never reach the live databases.
if (testAppDatabaseUrl) process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = testAppDatabaseUrl;
if (testEnterpriseAppDatabaseUrl) {
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE = testEnterpriseAppDatabaseUrl;
}

// Run the tests inside the real Workers runtime (workerd, via Miniflare),
// using the same cloudflare.config.ts that `cf dev` and `cf deploy` use.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      // The AI binding (Workers AI) can only run on Cloudflare's network, so a
      // test would need a Cloudflare login and use real quota. Off: tests and
      // CI need no network and no login, and embed with the offline test
      // embedder (EMBEDDER=test below). Hyperdrive here is local, so unaffected.
      remoteBindings: false,
      miniflare: {
        bindings: {
          // Makes src/embed.ts use the deterministic test embedder.
          EMBEDDER: "test",
          // The test embedder's scores are on a lower scale than the real
          // model's, so the abstain threshold for tests is lower too.
          POLICY_MIN_SIMILARITY: "0.3",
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
          // The same, for the dedicated database: test/tenancy/cross-tenant.test.ts
          // uses it to prove which companies' rows exist in each database at
          // all, past row-level security.
          TEST_ENTERPRISE_OWNER_DATABASE_URL: testEnterpriseDatabaseUrl ?? "",
          // The same D1 migrations cf applies, so tests use the real auth schema.
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
        // The real test databases on the Neon `step-08` branch, as the
        // connector role: the shared one and the enterprise company's.
        hyperdrives: {
          HYPERDRIVE: testAppDatabaseUrl ?? "",
          HYPERDRIVE_ENTERPRISE: testEnterpriseAppDatabaseUrl ?? "",
        },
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
