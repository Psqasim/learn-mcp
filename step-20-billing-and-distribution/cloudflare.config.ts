import { bindings, defineConfig, exports, triggers } from "cf/config";

// The Worker's whole configuration (converted from step 19's wrangler.jsonc
// with `cf migrate`). Secrets are not here: set each one with
// `cf workers secrets update <NAME>`; locally they come from .dev.vars.
// D1 migrations live in migrations/: pass --dir when applying them.

export default defineConfig({
	worker: {
		// Each step deploys as its own Worker, so earlier steps stay live while graded.
		name: "learn-mcp-step-20",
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
		// Queue consumers (steps 12 and 15). No hourly cron here: the free plan allows
		// 5 per account and earlier steps hold them. The handler stays in src/index.ts.
		triggers: [
			triggers.queue({
				maxBatchSize: 10,
				maxBatchTimeout: 2,
				maxRetries: 4,
				name: "learn-mcp-step-20-events",
			}),
			triggers.queue({
				deadLetterQueue: "learn-mcp-step-20-order-imports-dlq",
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxConcurrency: 1,
				maxRetries: 3,
				name: "learn-mcp-step-20-order-imports",
			}),
			triggers.queue({
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxRetries: 100,
				name: "learn-mcp-step-20-order-imports-dlq",
			}),
		],
		env: {
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-20.psqasim2.workers.dev"),
			DB: bindings.d1({
				name: "learn-mcp-step-20-auth",
				id: "e27349d5-69af-4727-a77b-00d642af62b4",
			}),
			// Neon through Hyperdrive (query caching OFF, connector role stockroom_app):
			// step 14's two configs, reused, on the shared `step-08` branch.
			HYPERDRIVE: bindings.hyperdrive({
				id: "5885918607804ab1a20936799e9c6727",
			}),
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "ba55992696114738b8c22f1700de0660",
			}),
			// A read-mostly cache of company settings, under org:<orgId>:... keys.
			SETTINGS: bindings.kv({
				id: "3b99e353bcf847349f3439f12c729b0e",
			}),
			ORDER_IMPORTS: bindings.queue({
				name: "learn-mcp-step-20-order-imports",
			}),
			EVENTS_QUEUE: bindings.queue({
				name: "learn-mcp-step-20-events",
			}),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-20",
				exportName: "UserState",
			}),
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-20-sales-report",
				worker: "learn-mcp-step-20",
				exportName: "SalesReportWorkflow",
			}),
			AI: bindings.ai({}),
			// One counter per company for the month's usage (step 20), named org:<orgId>.
			COMPANY_USAGE: bindings.durableObject({
				worker: "learn-mcp-step-20",
				exportName: "CompanyUsage",
			}),
			// Stripe test-mode products for the paid plans (not secrets).
			STRIPE_PRODUCT_PRO: bindings.text("prod_Vn5mevswFckwEG"),
			STRIPE_PRODUCT_TEAM: bindings.text("prod_Vn5mzLEbH0izX1"),
			// "off" for a ChatGPT directory listing: limits stay, upgrade links go.
			UPGRADE_LINKS: bindings.text("on"),
			// A ceiling on requests per person to /mcp (step 16).
			REQUEST_LIMIT: bindings.rateLimit({
				namespace: "2001",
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
			SalesReportWorkflow: exports.workflow({
				name: "learn-mcp-step-20-sales-report",
			}),
		},
	},
});
