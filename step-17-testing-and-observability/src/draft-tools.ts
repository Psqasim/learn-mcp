// The order draft tools: build an order over several messages, then record it.
// The draft lives in the caller's own Durable Object (src/user-state.ts); the
// order is saved with the same createOrder() that create_order uses.
import { confirmAction, confirmationToken } from "./confirm";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { requestPublish } from "./events";
import { createOrder, OrderRejected, type CreatedOrder } from "./orders";
import { tenantObjectName, type TenantContext } from "./tenant";
import { MAX_DRAFT_ITEMS, MAX_QUANTITY, WRITES_PER_MINUTE, type Draft } from "./user-state";

// This caller's object, named from the verified ids only.
export function userState(tenant: TenantContext) {
  return env.USER_STATE.getByName(tenantObjectName(tenant));
}

function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

const contentsOf = (draft: { customer: string | null; items: { product: string; quantity: number }[] }) => ({
  customer: draft.customer,
  items: draft.items,
});

const UNAVAILABLE = "Your draft is temporarily unavailable. Wait a moment and try again.";

// Every write tool starts with this. Returns the refusal, or null to go on.
// If the counter can't be reached we refuse: an unlimited write is worse.
export async function rateLimit(tenant: TenantContext) {
  let result;
  try {
    result = await userState(tenant).takeWrite();
  } catch (error) {
    console.error("Rate limit error:", error instanceof Error ? error.message : error);
    return toolError("Writes are temporarily unavailable. Wait a moment and try again. Nothing was changed.");
  }
  return result.allowed
    ? null
    : toolError(
        `Rate limit: at most ${WRITES_PER_MINUTE} changes per minute for each user. ` +
          `Try again in ${result.retryAfterSeconds} seconds. Nothing was changed.`,
      );
}

const draftSchema = z.object({
  customer: z.string().nullable(),
  items: z.array(z.object({ product: z.string(), quantity: z.number() })),
  updatedAt: z.string().nullable(),
});

function draftText(draft: Draft): string {
  if (!draft.updatedAt) return "The draft is empty.";
  const lines = draft.items.map((item) => `- ${item.quantity} x ${item.product}`);
  return `Draft for ${draft.customer ?? "(no customer yet)"}:\n${lines.join("\n") || "- no products yet"}`;
}

function draftAnswer(draft: Draft) {
  return { content: [{ type: "text" as const, text: draftText(draft) }], structuredContent: { draft } };
}

export function registerDraftTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the order draft",
      description:
        "Build an order over several messages: set the draft's customer and/or add products. A product already " +
        "in the draft has the new quantity added to it. Use it when the user is putting an order together piece " +
        "by piece. Nothing is recorded as a sale until submit_draft. Names are checked at submit. Each user has " +
        "one draft; it is removed after 24 hours without a change.",
      inputSchema: z
        .object({
          customer: z.string().trim().min(1).max(100).optional().describe("The customer's exact name or email."),
          items: z
            .array(
              z.object({
                product: z.string().trim().min(1).max(100).describe("The product's exact name."),
                quantity: z.number().int().min(1).max(MAX_QUANTITY).describe("Units to add."),
              }),
            )
            .min(1)
            .max(MAX_DRAFT_ITEMS)
            .optional()
            .describe("Products to add."),
        })
        .strict()
        .refine((change) => change.customer || change.items, "Give a customer, products, or both."),
      outputSchema: z.object({ draft: draftSchema }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, items }) => {
      const limited = await rateLimit(tenant);
      if (limited) return limited;
      let result;
      try {
        result = await userState(tenant).addToDraft({ customer, items });
      } catch {
        return toolError(UNAVAILABLE);
      }
      return result.ok ? draftAnswer(result.draft) : toolError(result.reason);
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the order draft",
      description: "Show the order draft you are building: its customer, products and quantities. Changes nothing.",
      inputSchema: z.object({}).strict(),
      outputSchema: z.object({ draft: draftSchema }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        return draftAnswer(await userState(tenant).viewDraft());
      } catch {
        return toolError(UNAVAILABLE);
      }
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear the order draft",
      description:
        "Throw away your whole order draft. No recorded order is touched. Use it when the user wants to start " +
        "again or drop the order.",
      inputSchema: z.object({ confirmationToken }).strict(),
      outputSchema: z.object({ draft: draftSchema }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmationToken: token }, ctx) => {
      const limited = await rateLimit(tenant);
      if (limited) return limited;
      let result;
      try {
        // An empty draft has nothing to lose, so it doesn't ask.
        const draft = await userState(tenant).viewDraft();
        if (draft && (draft.customer || draft.items.length > 0)) {
          const ask = await confirmAction(tenant, ctx, {
            tool: "clear_draft",
            args: { customer: draft.customer, items: draft.items },
            summary: `This throws away your order draft (${draft.items.length} product line(s)).`,
            word: "CLEAR",
            token,
          });
          if (ask) return ask;
        }
        result = await userState(tenant).clearDraft();
      } catch {
        return toolError(UNAVAILABLE);
      }
      return result.ok ? draftAnswer(result.draft) : toolError(result.reason);
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Record the draft as an order",
      description:
        "Record your order draft as a real sales order, dated today, at the current list prices. Use it only " +
        "when the user asks to submit or record the draft; show them the draft and confirm first. The draft is " +
        "cleared only after the order is saved. If it can't be saved, the draft is kept.",
      inputSchema: z.object({ confirmationToken }).strict(),
      outputSchema: z.object({
        orderNumber: z.string(),
        orderDate: z.string(),
        customer: z.string(),
        city: z.string(),
        lines: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))),
        orderTotal: z.string(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ confirmationToken: token }, ctx) => {
      const limited = await rateLimit(tenant);
      if (limited) return limited;

      const state = userState(tenant);
      let draft;
      try {
        draft = await state.viewDraft();
      } catch {
        return toolError(UNAVAILABLE);
      }
      // The confirmation is bound to what the draft holds now. An incomplete
      // draft is not asked about: startSubmit says what is missing.
      const shown = contentsOf(draft);
      if (draft.customer && draft.items.length > 0) {
        const lines = draft.items.map((i) => `${i.quantity} x ${i.product}`).join(", ");
        const question = await confirmAction(tenant, ctx, {
          tool: "submit_draft",
          args: shown,
          summary: `This records your draft as a real order for ${draft.customer}: ${lines}.`,
          word: "SUBMIT",
          token,
        });
        if (question) return question;
      }

      let start;
      try {
        start = await state.startSubmit(new Date().toISOString().slice(0, 10));
      } catch {
        return toolError(UNAVAILABLE);
      }
      if (!start.ok) return toolError(start.reason);
      const { draft: submitted, orderNumber, orderDate } = start;
      // Changed between the question and now: nobody said yes to this one.
      if (JSON.stringify(contentsOf(submitted)) !== JSON.stringify(shown)) {
        await state.releaseSubmit(orderNumber);
        return toolError("The draft changed while it was being confirmed. Nothing was recorded: call submit_draft again.");
      }

      let created: CreatedOrder;
      try {
        created = await forTenant(tenant, (db) =>
          createOrder(db, tenant.orgId, { customer: submitted.customer!, items: submitted.items, orderDate, orderNumber }),
        );
      } catch (error) {
        await state.releaseSubmit(orderNumber);
        if (error instanceof OrderRejected) {
          return toolError(`${error.message} Your draft is kept: fix it with clear_draft and add_to_draft.`);
        }
        // 23505: the order number is taken, so an earlier submit of this draft
        // did save, although its answer never arrived.
        if ((error as { code?: unknown } | null)?.code === "23505") {
          return toolError(
            `This draft was already recorded as order ${orderNumber}, so nothing new was saved. Check it with ` +
              "list_orders, then call clear_draft before starting another order.",
          );
        }
        console.error("Sales database error:", error instanceof Error ? error.message : error);
        return toolError("The sales database is temporarily unavailable. Your draft is kept: try again in a moment.");
      }

      await requestPublish(tenant);

      let cleared = true;
      try {
        await state.finishSubmit(orderNumber);
      } catch (error) {
        // The order is saved; a leftover draft can't be recorded twice.
        console.error("Draft cleanup failed:", error instanceof Error ? error.message : error);
        cleared = false;
      }
      const lines = created.lines.map((line) => `- ${line.quantity} x ${line.product} = ${line.line_total}`);
      const text =
        `Recorded order ${created.orderNumber} for ${created.customer} (${created.city}) on ${created.orderDate}, ` +
        `total ${created.orderTotal}:\n${lines.join("\n")}\n` +
        (cleared
          ? "The draft is now empty."
          : "The order is saved, but the draft could not be cleared. Do not submit it again: call clear_draft in a minute.");
      return { content: [{ type: "text", text }], structuredContent: { ...created } };
    },
  );
}
