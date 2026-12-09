// Runs before the test files: gives the test D1 the same tables as production.
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, vi } from "vitest";

// TEST_MIGRATIONS is a test-only binding set in vitest.config.ts.
const testEnv = env as typeof env & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS);

// Orders raise events (step 15). Their queue is held back, so no consumer runs
// in the middle of another file's test; test/events.test.ts captures it.
beforeEach(() => {
  vi.spyOn(env.EVENTS_QUEUE, "send").mockResolvedValue({} as QueueSendResponse);
});
