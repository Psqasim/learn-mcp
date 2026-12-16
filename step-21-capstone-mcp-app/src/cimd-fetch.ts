import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { ALLOWED_CLIENT_HOSTS } from "./client-policy";

// Client ID Metadata Documents (CIMD): an AI app's client_id is an HTTPS URL,
// and our auth server fetches that URL to learn the app's name and redirect
// URIs. Fetching a URL that a stranger chose is risky (SSRF), so two guards:

// 1. An allowlist of the AI apps we expect. Any other client_id URL is refused
//    before a request is made. Unknown hosts are logged, so a real client we
//    forgot shows up in the Worker logs (checked when we connect Claude and
//    ChatGPT). The host list lives in client-policy.ts.

export function isAllowedClientIdUrl(clientIdUrl: string): boolean {
  try {
    const url = new URL(clientIdUrl);
    const allowed =
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.port === "" &&
      ALLOWED_CLIENT_HOSTS.has(url.hostname);
    if (!allowed) console.warn("CIMD client_id refused (host not on the allowlist):", url.hostname);
    return allowed;
  } catch {
    return false;
  }
}

// 2. A careful fetch: HTTPS only, GET or HEAD only, no redirects, a time limit
//    and a size limit. Workers' outbound fetch can't reach private networks,
//    which covers "refuse private addresses". Pinning the resolved IP address,
//    which Better Auth also asks for, isn't possible with fetch on Workers;
//    that gap is recorded in NOTES.md.
const FETCH_TIMEOUT_MS = 5_000;
const MAX_DOCUMENT_BYTES = 64 * 1024;

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  const method = (init?.method ?? "GET").toUpperCase();
  if (url.protocol !== "https:") throw new Error("Client metadata must be fetched over HTTPS.");
  if (method !== "GET" && method !== "HEAD") throw new Error("Only GET and HEAD are allowed.");

  const response = await fetch(url, {
    method,
    headers: init?.headers,
    redirect: "manual",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  // 304 Not Modified is NOT a redirect. Better Auth keeps the document it
  // fetched earlier and, once the server's max-age is over, asks again with
  // If-None-Match. A server that says "unchanged" answers 304 with no body, and
  // Better Auth joins that with its cached copy. Refusing it, as every other
  // 3xx, made the second sign-in from the same app fail ("redirect blocked")
  // about five minutes after the first one worked. A Response with a null body
  // status (304) must be built without a body.
  if (response.status === 304) {
    await response.body?.cancel();
    return new Response(null, { status: 304, headers: response.headers });
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new Error("Client metadata redirects are refused.");
  }

  // Enforce the size limit BEFORE the body is in memory: refuse early when
  // the server announces a big body, and stop reading the moment the bytes
  // received pass the limit (a server can leave Content-Length out or lie).
  const announced = Number(response.headers.get("content-length"));
  if (Number.isFinite(announced) && announced > MAX_DOCUMENT_BYTES) {
    await response.body?.cancel();
    throw new Error("Client metadata document is too large.");
  }
  const body = await readAtMost(response, MAX_DOCUMENT_BYTES);
  return new Response(body, { status: response.status, headers: response.headers });
};

async function readAtMost(response: Response, limit: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error("Client metadata document is too large.");
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
