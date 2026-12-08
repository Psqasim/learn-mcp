// Sending to a subscriber's URL: the URL checks, the Standard Webhooks
// signature, and one POST. The URL comes from a client, so it is treated as
// hostile: https only, a public host name, no redirects.

const TIMEOUT_MS = 5000;

// Private, loopback, link-local and other non-public ranges.
export function privateAddress(address: string): boolean {
  if (address.includes(":")) {
    const a = address.toLowerCase();
    // Only global unicast (2000::/3) is public, less its special blocks:
    // 2001::/23, documentation (2001:db8::/32, 3fff::/20) and 6to4 (2002::/16).
    const [first = "", second = ""] = a.split(":");
    const next = parseInt(second || "0", 16);
    return (
      !/^[23][0-9a-f]{3}$/.test(first) || first === "2002" ||
      (first === "2001" && (next < 0x200 || next === 0xdb8)) || (first === "3fff" && next < 0x1000)
    );
  }
  const [a = 0, b = 0, c = 0] = address.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113) || (a === 192 && b === 88 && c === 99)
  );
}

// Why this URL may not be used, from its text alone; null if it may.
export function urlProblem(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "It is not a valid URL.";
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:") return "It must use https.";
  if (url.username || url.password) return "It must not contain a user name or password.";
  if (url.port && url.port !== "443") return "It must use the standard https port.";
  // URL() turns every way of writing an IPv4 address into dotted form.
  if (host.startsWith("[") || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return "It must use a host name, not an IP address.";
  if (!host.includes(".") || /(^|\.)(localhost|local|internal|lan|home|test|invalid|onion)$/.test(host)) {
    return "It must be a public host name.";
  }
  return null;
}

// The host's addresses, asked over DNS-over-HTTPS.
async function resolve(host: string): Promise<string[]> {
  const answers = await Promise.all(
    ["A", "AAAA"].map(async (type) => {
      const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { accept: "application/dns-json" },
      });
      const body = (await response.json()) as { Answer?: { type: number; data: string }[] };
      return (body.Answer ?? []).filter((a) => a.type === 1 || a.type === 28).map((a) => a.data);
    }),
  );
  return answers.flat();
}

// Checked again at every send, because a name's addresses can change.
export async function destinationProblem(text: string): Promise<string | null> {
  const problem = urlProblem(text);
  if (problem) return problem;
  const addresses = await resolve(new URL(text).hostname);
  if (addresses.length === 0) return "The host name does not resolve.";
  return addresses.some(privateAddress) ? "The host name points at a private address." : null;
}

const SECRET = /^whsec_[A-Za-z0-9+/]+={0,2}$/;

// whsec_ followed by the base64 of 24 to 64 random bytes.
export function validSecret(secret: string): boolean {
  if (!SECRET.test(secret)) return false;
  try {
    const length = atob(secret.slice(6)).length;
    return length >= 24 && length <= 64;
  } catch {
    return false;
  }
}

export async function sign(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const bytes = Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
}

// One signed POST. messageId stays the same across retries of one delivery.
export async function post(
  target: { url: string; secret: string; subscriptionId: string },
  messageId: string,
  payload: unknown,
): Promise<Response> {
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  return fetch(target.url, {
    method: "POST",
    // A redirect could lead anywhere, past the checks above: not followed.
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      "content-type": "application/json",
      "webhook-id": messageId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": await sign(target.secret, messageId, timestamp, body),
      "x-mcp-subscription-id": target.subscriptionId,
    },
    body,
  });
}

// The endpoint must echo our random challenge before anything is sent to it:
// proof that whoever runs it wants these events.
export async function verifyEndpoint(target: { url: string; secret: string; subscriptionId: string }): Promise<boolean> {
  const challenge = crypto.randomUUID();
  try {
    const response = await post(target, `msg_verification_${crypto.randomUUID()}`, { type: "verification", challenge });
    if (!response.ok) return false;
    const answer = (await response.json()) as { challenge?: unknown };
    // Compared in constant time, as the Events specification asks.
    const given = new TextEncoder().encode(typeof answer.challenge === "string" ? answer.challenge : "");
    const expected = new TextEncoder().encode(challenge);
    return given.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(given, expected);
  } catch {
    return false;
  }
}
