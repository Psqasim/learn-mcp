// Secrets aren't in cloudflare.config.ts, so `cf workers types` can't see them.
// Declare their names here (never their values) so TypeScript knows they exist.
// Locally they come from .dev.vars; deployed, from `cf workers secrets update`.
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
    // Stripe, test mode only. Read only by src/stripe.ts.
    STRIPE_SECRET_KEY?: string;
    STRIPE_WEBHOOK_SECRET?: string;
    COMPANY_USAGE: DurableObjectNamespace<import("./company-usage").CompanyUsage>;
    // The config binds these two by Worker name, which types them without their
    // class. Naming the class here gives their methods and payload types.
    USER_STATE: DurableObjectNamespace<import("./user-state").UserState>;
    SALES_REPORT: Workflow<import("./report-workflow").ReportParams>;
    // No DATABASE_URL: the Worker reaches Neon only through the HYPERDRIVE
    // binding (declared in cloudflare.config.ts, so `cf workers types` adds it).
  }
}
