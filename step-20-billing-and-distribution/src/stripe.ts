// The only file that talks to Stripe (step 20). Test mode only: a live key is
// refused. No SDK: two HTTPS calls and one HMAC check are all this needs.
import { env } from "cloudflare:workers";
import type { PaidPlan } from "./plans";

const API = "https://api.stripe.com/v1";

export class StripeError extends Error {
  override name = "StripeError";
}

function secretKey(): string {
  const key = env.STRIPE_SECRET_KEY;
  if (!key?.startsWith("sk_test_")) throw new StripeError("Stripe test mode is not set up on this server.");
  return key;
}

async function call<T>(path: string, form?: Record<string, string>, idempotencyKey?: string): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method: form ? "POST" : "GET",
    headers: {
      authorization: `Bearer ${secretKey()}`,
      ...(form && { "content-type": "application/x-www-form-urlencoded" }),
      ...(idempotencyKey && { "idempotency-key": idempotencyKey }),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  // Stripe's error text is not passed on: it can quote account details.
  if (!response.ok) throw new StripeError(`Stripe answered ${response.status}.`);
  return (await response.json()) as T;
}

// A Checkout Session on Stripe's own page, for one subscription. No company id
// goes to Stripe: the server records which company the session is for, and the
// webhook looks it up there.
export async function createCheckoutSession(
  plan: PaidPlan,
  idempotencyKey: string,
): Promise<{ id: string; url: string }> {
  const productId = plan === "pro" ? env.STRIPE_PRODUCT_PRO : env.STRIPE_PRODUCT_TEAM;
  const product = await call<{ default_price?: string | null }>(`/products/${encodeURIComponent(productId)}`);
  if (!product.default_price) throw new StripeError("That plan has no price in Stripe.");
  const session = await call<{ id?: string; url?: string }>(
    "/checkout/sessions",
    {
      mode: "subscription",
      "line_items[0][price]": product.default_price,
      "line_items[0][quantity]": "1",
      success_url: `${env.BETTER_AUTH_URL}/billing/done`,
      cancel_url: `${env.BETTER_AUTH_URL}/billing/cancelled`,
    },
    idempotencyKey,
  );
  if (!session.id || !session.url) throw new StripeError("Stripe returned no checkout page.");
  return { id: session.id, url: session.url };
}

// How old a signed message may be, as Stripe's own libraries allow.
const TOLERANCE_SECONDS = 300;

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameText(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  return left.length === right.length && crypto.subtle.timingSafeEqual(left, right);
}

// Checks the Stripe-Signature header (t=<seconds>,v1=<hex>,...) over the exact
// bytes received. False for a missing secret, a bad or an old signature.
export async function verifySignature(
  payload: string,
  header: string | null,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !header) return false;
  const parts = header.split(",").map((part) => part.split("=", 2) as [string, string | undefined]);
  const timestamp = Number(parts.find(([k]) => k === "t")?.[1]);
  if (!Number.isInteger(timestamp) || Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) return false;
  const expected = await hmacHex(secret, `${timestamp}.${payload}`);
  return parts.some(([k, v]) => k === "v1" && v !== undefined && sameText(v, expected));
}
