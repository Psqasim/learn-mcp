// Every tool that changes something starts with rateLimit(): 20 changes per
// user per minute, counted in the caller's own Durable Object.
import { env } from "cloudflare:workers";
import { errorClass } from "./observe";
import { tenantObjectName, type TenantContext } from "./tenant";
import { WRITES_PER_MINUTE } from "./user-state";

// This caller's object, named from the verified ids only.
export function userState(tenant: TenantContext) {
  return env.USER_STATE.getByName(tenantObjectName(tenant));
}

export function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

// Returns the refusal, or null to go on. If the counter can't be reached we
// refuse: an unlimited write is worse.
export async function rateLimit(tenant: TenantContext) {
  let result;
  try {
    result = await userState(tenant).takeWrite();
  } catch (error) {
    console.error("Rate limit error:", errorClass(error));
    return toolError("Writes are temporarily unavailable. Wait a moment and try again. Nothing was changed.");
  }
  return result.allowed
    ? null
    : toolError(
        `Rate limit: at most ${WRITES_PER_MINUTE} changes per minute for each user. ` +
          `Try again in ${result.retryAfterSeconds} seconds. Nothing was changed.`,
      );
}
