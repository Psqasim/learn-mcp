// What a person can ask about money (step 20): get_my_plan shows the plan and
// this month's usage; upgrade_plan hands them Stripe's own payment page. Card
// details are never asked for in the chat or on a screen of ours.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { inputRequired, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { checkoutUrl, companyPlan, nextPlan, upgradeLinksOn, usedThisMonth } from "./billing";
import { errorClass } from "./observe";
import { PLAN_CODES, PLANS, resetDate } from "./plans";
import { rateLimit } from "./draft-tools";
import type { TenantContext } from "./tenant";
import { PLAN_URI } from "./widgets";

function showsUrls(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.["io.modelcontextprotocol/clientCapabilities"] as
    | { elicitation?: { url?: unknown } }
    | undefined;
  return Boolean(capabilities?.elicitation?.url);
}

const text = (value: string) => ({ type: "text" as const, text: value });

export function registerPlanTools(server: McpServer, tenant: TenantContext): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      _meta: { ui: { resourceUri: PLAN_URI } },
      title: "Show my plan and usage",
      description:
        "Your company's Stockroom plan, how many of this month's units are used, and when the count starts again. " +
        "Use it for questions about the plan, limits, usage or why something was refused. It costs no units. " +
        "A screen shows the numbers: don't repeat them all.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({
        // Left out when upgrade links are off: a directory listing may not show plans.
        plan: z.enum(PLAN_CODES).optional(),
        name: z.string().optional(),
        used: z.number(),
        limit: z.number(),
        remaining: z.number(),
        resetsOn: z.string(),
        backgroundWork: z.boolean(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const { plan } = await companyPlan(tenant);
      const { name, monthlyUnits: limit, backgroundWork } = PLANS[plan];
      const used = await usedThisMonth(tenant.orgId);
      const showPlan = upgradeLinksOn();
      const result = {
        ...(showPlan && { plan, name }),
        used,
        limit,
        remaining: Math.max(0, limit - used),
        resetsOn: resetDate(),
        backgroundWork,
      };
      return {
        content: [
          text(
            `${showPlan ? `Plan: ${name}. ` : ""}Used ${used} of ${limit} units this month; ${result.remaining} left. ` +
              `The count starts again on ${result.resetsOn}. ` +
              `Sales reports and bulk imports are ${backgroundWork ? "included" : "not included"}.`,
          ),
        ],
        structuredContent: result,
      };
    },
  );

  // A directory that forbids selling gets no way to buy: the tool is not there.
  if (!upgradeLinksOn()) return;

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the plan",
      description:
        "Start a paid plan for your company: pro (29 USD a month) or team (99 USD a month). Only a company owner " +
        "or admin can. It returns a link to Stripe's payment page; payment happens there, never in this chat. " +
        "Never ask for card details.",
      inputSchema: z.object({ plan: z.enum(["pro", "team"]).describe("The plan to buy.") }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async ({ plan }, ctx) => {
      if (tenant.role !== "admin") {
        return { isError: true, content: [text("Only a company owner or admin can change the plan. Nothing was done.")] };
      }
      // The retry after a client showed the link: don't ask a second time.
      if (ctx.mcpReq.inputResponses && "pay" in ctx.mcpReq.inputResponses) {
        return {
          content: [
            text("The plan changes only when Stripe confirms the payment. Call get_my_plan to see the current plan."),
          ],
        };
      }
      const limited = await rateLimit(tenant);
      if (limited) return limited;
      const current = (await companyPlan(tenant)).plan;
      if (current === plan || nextPlan(current) === null) {
        return { content: [text(`Your company is already on the ${PLANS[current].name} plan. Nothing was done.`)] };
      }
      let url: string;
      try {
        url = await checkoutUrl(tenant, plan);
      } catch (error) {
        console.error(`Checkout failed (request ${tenant.requestId}):`, errorClass(error));
        return { isError: true, content: [text("The payment page can't be opened right now. Nothing was charged.")] };
      }
      if (showsUrls(ctx)) {
        return inputRequired({
          inputRequests: {
            pay: inputRequired.elicitUrl({
              message: `Pay for the ${PLANS[plan].name} plan on Stripe's secure page.`,
              url,
            }),
          },
        });
      }
      return {
        content: [
          text(
            `To pay for the ${PLANS[plan].name} plan, open this link in your browser: ${url}\n` +
              "The plan changes only when Stripe confirms the payment.",
          ),
        ],
      };
    },
  );
}
