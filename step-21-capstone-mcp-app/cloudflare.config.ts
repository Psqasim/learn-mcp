import { bindings, defineConfig, exports } from "cf/config";

// The Worker's whole configuration . Secrets are not here: set each one with
// `cf workers secrets update <NAME>`; locally they come from .dev.vars.
// D1 migrations live in migrations/: pass --dir when applying them.

// Two environments from one file:
//   production: `cf deploy`                 -> learn-mcp-step-21
//   staging:    `cf deploy --mode staging`  -> learn-mcp-step-21-staging
// Staging shares nothing with production: its own D1, KV, Hyperdrive config
// (to the Neon database inventory_staging), Durable Objects, rate-limit
// counters and secrets. It has no Stripe keys, so upgrade links are off there.
const PRODUCTION = {
	name: "learn-mcp-step-21",
	d1: { name: "learn-mcp-step-21-auth", id: "9c5e750f-1d98-4163-8576-79ec8fb2ba11" },
	hyperdrive: "57dd4cb0ae0941fc96314e249ec5d9f9",
	kv: "6cfed97dfbfb4096bf455b6a436b23bf",
	rateLimit: "2101",
	upgradeLinks: "on",
};

// The three ids are filled in when the staging resources are created (RELEASE.md).
const STAGING: typeof PRODUCTION = {
	name: "learn-mcp-step-21-staging",
	d1: { name: "learn-mcp-step-21-staging-auth", id: "2857699f-de4b-4dfd-96e8-da53e0eee885" },
	hyperdrive: "8c91678501cb4d5c9e6f5c00f867ec4b",
	kv: "4d8086775fa2494ebcbb8fb244124822",
	rateLimit: "2102",
	upgradeLinks: "off",
};

export default defineConfig(({ mode }) => {
	const target = mode === "staging" ? STAGING : PRODUCTION;
	return {
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while graded.
		name: target.name,
		compatibilityDate: "2026-12-08",
		entrypoint: "src/index.ts",
		observability: {
			enabled: true,
			logs: {
				enabled: true,
				headSamplingRate: 1,
			},
			traces: {
				enabled: true,
				headSamplingRate: 1,
			},
		},
		env: {
			BETTER_AUTH_URL: bindings.text(`https://${target.name}.psqasim2.workers.dev`),
			DB: bindings.d1(target.d1),
			// Neon through Hyperdrive (query caching OFF, connector role stockroom_app).
			HYPERDRIVE: bindings.hyperdrive({ id: target.hyperdrive }),
			// A read-mostly cache of company settings, under org:<orgId>:... keys.
			SETTINGS: bindings.kv({ id: target.kv }),
			USER_STATE: bindings.durableObject({
				worker: target.name,
				exportName: "UserState",
			}),
			// One counter per company for the month's usage (step 20), named org:<orgId>.
			COMPANY_USAGE: bindings.durableObject({
				worker: target.name,
				exportName: "CompanyUsage",
			}),
			// Stripe test-mode products for the paid plans (not secrets).
			STRIPE_PRODUCT_PRO: bindings.text("prod_Vn5mevswFckwEG"),
			STRIPE_PRODUCT_TEAM: bindings.text("prod_Vn5mzLEbH0izX1"),
			// "off" for a ChatGPT directory listing: limits stay, upgrade links go.
			UPGRADE_LINKS: bindings.text(target.upgradeLinks),
			// A ceiling on requests per person to /mcp (step 16).
			REQUEST_LIMIT: bindings.rateLimit({
				namespace: target.rateLimit,
				simple: {
					limit: 120,
					period: 60,
				},
			}),
		},
		exports: {
			CompanyUsage: exports.durableObject({
				storage: "sqlite",
			}),
			UserState: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
};
});
