// Secrets aren't in wrangler.jsonc, so `wrangler types` can't see them.
// Declare their names here (never their values) so TypeScript knows they exist.
// Locally they come from .dev.vars; deployed, from `wrangler secret put`.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string;
    // Seals confirmations (src/confirm.ts). At least 32 random bytes.
    REQUEST_STATE_KEY: string;
    // Set to "test" only by vitest.config.ts: embeds with the offline test
    // embedder instead of Workers AI. Never set on the deployed Worker.
    EMBEDDER?: string;
    // Set only by vitest.config.ts: the similarity threshold for the offline
    // test embedder. Not set on the deployed Worker (src/search.ts has a default).
    POLICY_MIN_SIMILARITY?: string;
    // No DATABASE_URL: the Worker reaches Neon only through the HYPERDRIVE
    // binding (declared in wrangler.jsonc, so `wrangler types` adds it).
  }
}
