// Asking the user before something destructive or hard to undo (step 16).
//
// A client that can show a form gets input_required: the user types a word, and
// the client calls again with the answer and our sealed requestState. Any other
// client gets a summary and a sealed token that a second call must send back.
//
// The seal (HMAC, with REQUEST_STATE_KEY) is bound to the company, the user,
// the tool and its arguments, expires after 5 minutes, and works once.
import {
  acceptedContent,
  createRequestStateCodec,
  inputRequired,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { userState } from "./rate-limit";
import { CONFIRMATION_NEEDED } from "./guard";
import type { TenantContext } from "./tenant";

export const CONFIRM_TTL_SECONDS = 300;

// The end of a description for a tool whose server-side confirmation always
// runs. Step 17's evals: told to "confirm with the user first", ChatGPT asked
// in chat and never called the tool, while Claude called it at once.
export const SERVER_CONFIRMS =
  "Call it without asking in chat first: the server itself asks the user to confirm before anything is changed.";

export const confirmationToken = z
  .string()
  .max(2000)
  .optional()
  .describe(
    "Only for a second call: the token the first call returned when it asked for confirmation. Pass it back " +
      "unchanged, with the same arguments, and only after the user has said yes.",
  );

interface Sealed {
  id: string;
  via: "form" | "token";
}

const answerSchema = z.object({ confirm: z.string().max(200) });

function showsForms(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const capabilities = envelope?.["io.modelcontextprotocol/clientCapabilities"] as
    | { elicitation?: { form?: unknown; url?: unknown } }
    | undefined;
  const elicitation = capabilities?.elicitation;
  // An empty elicitation object means form mode.
  return Boolean(elicitation && (elicitation.form || !elicitation.url));
}

const refusal = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

// null: confirmed, go ahead. Anything else: return it, and change nothing.
export async function confirmAction(
  tenant: TenantContext,
  ctx: ServerContext,
  // typed: set for a confirmation where a plain yes is not enough (a large
  // order). `answer` is what a client without forms sends back with the token.
  request: {
    tool: string;
    args: unknown;
    summary: string;
    word: string;
    token?: string;
    typed?: { argument: string; answer?: string };
  },
) {
  // No key, no confirmation, so nothing destructive runs.
  if (!env.REQUEST_STATE_KEY) {
    console.error("REQUEST_STATE_KEY is not set");
    return refusal("This action can't be confirmed because the server isn't set up for it. Nothing was done.");
  }
  const codec = createRequestStateCodec<Sealed>({
    key: env.REQUEST_STATE_KEY,
    ttlSeconds: CONFIRM_TTL_SECONDS,
    // The word is bound too: if what must be typed changes (a new threshold),
    // an earlier confirmation no longer fits.
    bind: () => JSON.stringify([tenant.orgId, tenant.userId, request.tool, request.args, request.word]),
  });
  const state = ctx.mcpReq.requestState<string>();
  const sealed = state ?? request.token;

  if (!sealed) {
    const id = crypto.randomUUID();
    if (showsForms(ctx)) {
      return inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message: `${request.summary} To confirm, type ${request.word}`,
            requestedSchema: {
              type: "object",
              properties: { confirm: { type: "string", title: `Type ${request.word}` } },
              required: ["confirm"],
            },
          }),
        },
        requestState: await codec.mint({ id, via: "form" }, ctx),
      });
    }
    const token = await codec.mint({ id, via: "token" }, ctx);
    const how = request.typed
      ? `them to type ${request.word}. Only if they type it, call ${request.tool} again with the same arguments, ` +
        `${request.typed.argument} set to what they typed, and`
      : `them to confirm. Only if they say yes, call ${request.tool} again with the same arguments and`;
    return refusal(
      `${CONFIRMATION_NEEDED} Nothing has been done yet. ${request.summary} Tell the user exactly this and ask ` +
        `${how} confirmationToken set to ${token}`,
    );
  }

  let payload: Sealed;
  try {
    payload = await codec.verify(sealed, ctx);
  } catch {
    return refusal(
      "That confirmation is not valid for this action, or it has expired. Nothing was done. Call the tool " +
        "again without a confirmation to start over.",
    );
  }
  // A form's state can't be used as a token, so the typed word can't be skipped.
  if (payload.via !== (state ? "form" : "token")) return refusal("That confirmation is not valid. Nothing was done.");
  if (payload.via === "form") {
    const answer = acceptedContent(ctx.mcpReq.inputResponses, "confirm", answerSchema);
    if (answer?.confirm.trim() !== request.word) return refusal("Not confirmed. Nothing was done.");
  }
  // Checked before the confirmation is used up, so a mistyped word can be retried.
  if (payload.via === "token" && request.typed && request.typed.answer?.trim() !== request.word) {
    return refusal(`Not confirmed: ${request.typed.argument} must be ${request.word}. Nothing was done.`);
  }
  if (!(await userState(tenant).useConfirmation(payload.id, CONFIRM_TTL_SECONDS * 1000))) {
    return refusal("That confirmation was already used. Nothing was done this time.");
  }
  return null;
}
