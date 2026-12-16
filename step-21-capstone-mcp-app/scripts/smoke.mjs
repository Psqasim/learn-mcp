// npm run smoke -- <base URL>
// The check that runs against a deployed environment before anyone is asked to
// approve the next one. It needs no sign-in, so it can run in CI with no
// secret, and it answers one question: is this the server we meant to ship,
// reachable and locked?
//
//   - /mcp refuses a request with no token (401), and says where to sign in;
//   - the sign-in metadata is public and names THIS environment's URL, so a
//     staging deploy can never advertise the production address;
//   - an oversized body is refused, and an unknown path is a plain 404.
//
// Tenant isolation against the live data is checked by hand with two
// companies (RELEASE.md), and on the staging database by isolation-check.mjs.
const base = (process.argv[2] ?? process.env.SMOKE_URL ?? "").replace(/\/+$/, "");
if (!/^https:\/\/.+/.test(base)) {
  console.error("Usage: npm run smoke -- https://<worker>.<subdomain>.workers.dev");
  process.exit(1);
}

let failed = 0;
// A Worker deployed a moment ago can answer 404 from an edge location that has
// not received it yet. So a failing check is tried again a few times before it
// counts: a real fault fails every time, a rollout delay does not.
const ATTEMPTS = 4;
const WAIT_MS = 8000;
async function check(name, run) {
  let last;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      await run();
      console.log(`ok   ${name}${attempt > 1 ? ` (attempt ${attempt})` : ""}`);
      return;
    } catch (error) {
      last = error;
      if (attempt < ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    }
  }
  failed += 1;
  console.log(`FAIL ${name}: ${last.message}`);
}
function expect(condition, message) {
  if (!condition) throw new Error(message);
}

await check("/mcp without a token is 401 and points to the sign-in metadata", async () => {
  const response = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", "mcp-method": "tools/list" },
    body: "{}",
  });
  expect(response.status === 401, `status ${response.status}`);
  const challenge = response.headers.get("www-authenticate") ?? "";
  expect(challenge.includes("resource_metadata"), "no resource_metadata in WWW-Authenticate");
  expect(challenge.includes(new URL(base).host), "challenge names another host than this environment");
});

await check("protected-resource metadata names this environment", async () => {
  const response = await fetch(`${base}/.well-known/oauth-protected-resource/mcp`);
  expect(response.status === 200, `status ${response.status}`);
  const body = await response.json();
  expect(String(body.resource).startsWith(base), `resource is ${body.resource}`);
});

await check("authorization server metadata names this environment", async () => {
  const response = await fetch(`${base}/.well-known/oauth-authorization-server`);
  expect(response.status === 200, `status ${response.status}`);
  const body = await response.json();
  expect(String(body.issuer).startsWith(base), `issuer is ${body.issuer}`);
});

await check("an oversized body is refused before any work", async () => {
  const response = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", "mcp-method": "tools/call" },
    body: "x".repeat(600 * 1024),
  });
  expect([401, 413].includes(response.status), `status ${response.status}`);
});

await check("an unknown path is a plain 404", async () => {
  const response = await fetch(`${base}/no-such-page`);
  expect(response.status === 404, `status ${response.status}`);
});

if (failed > 0) {
  console.log(`${failed} check(s) failed for ${base}`);
  process.exit(1);
}
console.log(`All smoke checks passed for ${base}`);
