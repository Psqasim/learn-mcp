// Secrets aren't in wrangler.jsonc, so `wrangler types` can't see them.
// Declare their names here (never their values) so TypeScript knows they exist.
// Locally they come from .dev.vars; deployed, from `wrangler secret put`.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string;
    // No DATABASE_URL: the Worker reaches Neon only through the HYPERDRIVE
    // binding (declared in wrangler.jsonc, so `wrangler types` adds it).
  }
}
