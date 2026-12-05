// The two pages Better Auth's OAuth flow sends people to. Plain HTML with a
// few lines of script: no framework, no build step, easy to read.
//
// Better Auth redirects here with a *signed* query string (it ends in `sig=`).
// The pages hand that query back as `oauth_query`, so Better Auth can check
// nobody changed it and carry on where the flow stopped.
//
// Nothing from the URL is put into the HTML on the server. The consent page
// shows values from D1 and the signed query, always through escapeHtml(), so
// a crafted app name can't inject markup either.

import type { ConsentDetails } from "./consent";

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const STYLE = `
  body { font-family: system-ui, sans-serif; background: #f6f5f2; color: #1d1d1b; margin: 0; }
  main { max-width: 26rem; margin: 12vh auto; padding: 2rem; background: #fff; border-radius: 12px;
         box-shadow: 0 1px 4px rgba(0,0,0,.08); }
  h1 { font-size: 1.3rem; margin: 0 0 .75rem; }
  p { line-height: 1.5; }
  button { font: inherit; padding: .65rem 1.1rem; border-radius: 8px; border: 1px solid #1d1d1b;
           background: #1d1d1b; color: #fff; cursor: pointer; margin-right: .5rem; }
  button.secondary { background: #fff; color: #1d1d1b; }
  code { word-break: break-all; }
  #error { color: #b3261e; }
`;

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<main>${body}<p id="error" role="alert"></p></main>
<script>
const oauthQuery = location.search.slice(1);
async function post(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, oauth_query: oauthQuery }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.url) {
    document.getElementById("error").textContent = "Something went wrong. Close this window and connect again.";
    return;
  }
  location.href = data.url;
}
${script}
</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // The pages run only their own inline script and talk only to this Worker.
      "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'",
      "cache-control": "no-store",
    },
  });
}

export function signInPage(): Response {
  return page(
    "Sign in to Stockroom sales",
    `<h1>Sign in to Stockroom sales</h1>
<p>An AI app wants to use your company's sales data. Sign in with Google to continue.</p>
<button id="google">Sign in with Google</button>`,
    `// After Google, come straight back to the authorize step with the app's
// original OAuth request, so the flow continues to the consent page even if
// the browser dropped any state in between. Only the app's own OAuth fields
// are kept (Better Auth's signature fields are left out), and the path is
// relative, so it can only ever point at this Worker. Authorize checks every
// field again.
const OAUTH_FIELDS = ["response_type", "client_id", "redirect_uri", "scope", "state",
  "code_challenge", "code_challenge_method", "resource", "prompt", "ui_locales", "nonce"];
const incoming = new URLSearchParams(location.search);
const original = new URLSearchParams();
for (const name of OAUTH_FIELDS) {
  for (const value of incoming.getAll(name)) original.append(name, value);
}
const callbackURL = original.has("client_id") ? "/api/auth/oauth2/authorize?" + original.toString() : "/sign-in";
document.getElementById("google").addEventListener("click", () =>
  post("/api/auth/sign-in/social", { provider: "google", callbackURL }));`,
  );
}

export function consentPage(details: ConsentDetails | null): Response {
  if (!details) {
    return page(
      "Link not valid",
      `<h1>This sign-in link isn't valid</h1>
<p>It may have expired or been changed. Close this window and connect the app again from Claude or ChatGPT.</p>`,
      "",
    );
  }
  return page(
    "Allow access to your sales data",
    `<h1>Allow ${escapeHtml(details.appName)} to use your sales data?</h1>
<p>You are signed in as <strong>${escapeHtml(details.signedInAs)}</strong>.
Not you? Choose Deny, then connect again in a private browser window.</p>
<p>It will be able to <strong>read</strong> your company's sales data (customers, products, orders), <strong>record new orders</strong> for your company and, if you are an admin, list your company's members. It can't change or delete existing data.</p>
<p>After you allow it, you go back to <strong>${escapeHtml(details.redirectHost)}</strong>.
If that isn't the app you are connecting, choose Deny.</p>
<p>Requested access: <code>${escapeHtml(details.scope)}</code></p>
<button id="allow">Allow</button><button id="deny" class="secondary">Deny</button>`,
    `document.getElementById("allow").addEventListener("click", () => post("/api/auth/oauth2/consent", { accept: true }));
document.getElementById("deny").addEventListener("click", () => post("/api/auth/oauth2/consent", { accept: false }));`,
  );
}
