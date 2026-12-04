import { readFileSync } from "node:fs";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The test database's connection string comes from the git-ignored file
// .dev.vars.test (TEST_DATABASE_URL=...), never from the code or the repo.
function readTestDatabaseUrl(): string | undefined {
  try {
    const line = readFileSync(".dev.vars.test", "utf8")
      .split("\n")
      .find((l) => l.startsWith("TEST_DATABASE_URL="));
    return line?.slice("TEST_DATABASE_URL=".length).trim().replace(/^["']|["']$/g, "");
  } catch {
    return undefined;
  }
}

const testDatabaseUrl = readTestDatabaseUrl();
// The global setup (in Node) reads it from here to reset the test branch.
if (testDatabaseUrl) process.env.TEST_DATABASE_URL = testDatabaseUrl;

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
          // The real Neon `test` branch, so every query runs real SQL.
          DATABASE_URL: testDatabaseUrl ?? "",
          // The same D1 migrations wrangler applies, so tests use the real auth schema.
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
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
