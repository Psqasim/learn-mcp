// Secrets aren't in wrangler.jsonc, so `wrangler types` can't see them.
// Declare their names here (never their values) so TypeScript knows they exist.
// Locally they come from .dev.vars; deployed, from `wrangler secret put`.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string;
    // The Neon connection string (dev branch locally, step-05 branch deployed).
    DATABASE_URL: string;
  }
}
