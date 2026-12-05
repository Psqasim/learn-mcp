import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The test database's connection strings come from the git-ignored file
// .dev.vars.test, never from the code or the repo. Two roles, one branch
// (the Neon `step-06-test` branch):
//   TEST_DATABASE_URL      the owner: the global setup resets, migrates and seeds
//   TEST_APP_DATABASE_URL  the connector stockroom_app: what the Worker uses
function readTestVar(name: string): string | undefined {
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
// The Hyperdrive binding in tests: like wrangler dev, it connects straight to
// the database with a local connection string (no pool, no cache), here as
// the connector role, so tests see exactly what the deployed Worker sees.
if (testAppDatabaseUrl) process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = testAppDatabaseUrl;

// Run the tests inside the real Workers runtime (workerd, via Miniflare),
// using the same wrangler.jsonc that `wrangler dev` and `wrangler deploy` use.
export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          // Fake, test-only values for the auth secrets: tests never call Google.
          BETTER_AUTH_URL: "http://localhost:8787",
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-0123456789",
          GOOGLE_CLIENT_ID: "test-google-client-id",
          GOOGLE_CLIENT_SECRET: "test-google-client-secret",
          // TEST ONLY, and only the test branch: the owner role, which has
          // BYPASSRLS. test/query-check.test.ts runs every tool query as this
          // role to catch a query that forgot its own org_id filter, the one
          // bug row-level security hides. The deployed Worker has no such value.
          TEST_OWNER_DATABASE_URL: testDatabaseUrl ?? "",
          // The same D1 migrations wrangler applies, so tests use the real auth schema.
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
        // The real Neon `step-06-test` branch, as the connector role.
        hyperdrives: { HYPERDRIVE: testAppDatabaseUrl ?? "" },
      },
    })),
  ],
  test: {
    // Tests talk to a real Neon branch over the network, one new connection
    // per tool call, so a test that loops over ten questions needs more than
    // the default 5 seconds.
    testTimeout: 20_000,
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
