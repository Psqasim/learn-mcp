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

import type { CompanyChoice } from "./company-picker";
import type { ConsentDetails } from "./consent";
import type { InvitationView } from "./invitations";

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

// The company picker. Each button carries a company id the signed-in user
// belongs to; Better Auth's set-active endpoint checks the membership again,
// then the OAuth flow continues (postLogin: true) to the consent page.
export function selectCompanyPage(choices: CompanyChoice[] | null): Response {
  if (!choices || choices.length === 0) {
    return page(
      "Link not valid",
      `<h1>This sign-in link isn't valid</h1>
<p>It may have expired or been changed. Close this window and connect the app again from Claude or ChatGPT.</p>`,
      "",
    );
  }
  const buttons = choices
    .map(
      (c) =>
        `<p><button data-company="${escapeHtml(c.id)}">${escapeHtml(c.name)}</button> you are ${escapeHtml(c.role)}</p>`,
    )
    .join("\n");
  return page(
    "Choose a company",
    `<h1>Which company should this app work in?</h1>
<p>You belong to more than one company. The app will see only the company you choose. To switch later, disconnect and connect again.</p>
${buttons}`,
    `for (const button of document.querySelectorAll("button[data-company]")) {
  button.addEventListener("click", async () => {
    const chosen = await fetch("/api/auth/organization/set-active", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: button.dataset.company }),
    });
    if (!chosen.ok) {
      document.getElementById("error").textContent = "That company couldn't be chosen. Close this window and connect again.";
      return;
    }
    post("/api/auth/oauth2/continue", { postLogin: true });
  });
}`,
  );
}

// The invitation page. It never shows the invited address, and shows the
// company only to the person the invitation is for.
// Where Stripe's Checkout sends the browser back. It changes nothing: the plan
// changes only when Stripe's signed webhook arrives.
export function billingPage(paid: boolean): Response {
  return page(
    paid ? "Thank you" : "Payment cancelled",
    paid
      ? "<h1>Thank you</h1><p>Your plan changes as soon as Stripe confirms the payment. Ask the assistant to show your plan.</p><p>You can close this window.</p>"
      : "<h1>Payment cancelled</h1><p>Nothing was charged and your plan has not changed. You can close this window.</p>",
    "",
  );
}

export function invitePage(view: InvitationView, invitationId: string): Response {
  const close = "<p>You can close this window.</p>";
  switch (view.kind) {
    case "sign-in":
      return page(
        "Sign in to see your invitation",
        `<h1>You have been invited to a company on Stockroom</h1>
<p>Sign in with the Google account the invitation was sent to.</p>
<button id="google">Sign in with Google</button>`,
        `document.getElementById("google").addEventListener("click", () =>
  post("/api/auth/sign-in/social", { provider: "google", callbackURL: ${JSON.stringify(`/invite/${invitationId}`)} }));`,
      );
    case "not-found":
      return page("Invitation not found", `<h1>This invitation doesn't exist</h1><p>Check the link with the person who sent it.</p>`, "");
    case "used":
      return page("Invitation already used", `<h1>This invitation has already been used or cancelled</h1>${close}`, "");
    case "expired":
      return page("Invitation expired", `<h1>This invitation has expired</h1><p>Ask an admin of the company for a new one.</p>`, "");
    case "unverified":
      return page(
        "Email not verified",
        `<h1>Your Google email isn't verified</h1><p>Invitations can only be accepted with a verified address.</p>`,
        "",
      );
    case "wrong-account":
      return page(
        "Wrong account",
        `<h1>This invitation is for a different account</h1>
<p>Sign out, then open the link again and sign in with the Google account it was sent to.</p>
<button id="signout" class="secondary">Sign out</button>`,
        `document.getElementById("signout").addEventListener("click", async () => {
  await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  location.reload();
});`,
      );
    case "already-member":
      return page(
        "Already a member",
        `<h1>You are already a member of ${escapeHtml(view.companyName)}</h1>${close}`,
        "",
      );
    case "ready":
      return page(
        "Join a company",
        `<h1>Join ${escapeHtml(view.companyName)} as ${escapeHtml(view.role)}?</h1>
<p>You are signed in as <strong>${escapeHtml(view.signedInAs)}</strong>.</p>
<p>After you join, connect Stockroom again in Claude or ChatGPT and choose this company when asked.</p>
<button id="accept">Join</button>`,
        `document.getElementById("accept").addEventListener("click", async () => {
  const response = await fetch("/api/auth/organization/accept-invitation", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ invitationId: ${JSON.stringify(invitationId)} }),
  });
  document.querySelector("main h1").textContent = response.ok ? "You have joined." : "The invitation couldn't be accepted.";
  document.getElementById("accept").remove();
});`,
      );
  }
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
<p>It will be able to <strong>read</strong> your company's sales data (customers, products, orders), its policy documents and its settings, and <strong>record new orders</strong> for your company. If you are an admin, it can also <strong>change your company's settings</strong>, <strong>add or replace policy documents</strong> (a document with the same name is replaced, and its old text is removed) and <strong>invite or remove members</strong>. It can't change or delete existing sales data.</p>
<p>After you allow it, you go back to <strong>${escapeHtml(details.redirectHost)}</strong>.
If that isn't the app you are connecting, choose Deny.</p>
<p>Requested access: <code>${escapeHtml(details.scope)}</code></p>
<button id="allow">Allow</button><button id="deny" class="secondary">Deny</button>`,
    `document.getElementById("allow").addEventListener("click", () => post("/api/auth/oauth2/consent", { accept: true }));
document.getElementById("deny").addEventListener("click", () => post("/api/auth/oauth2/consent", { accept: false }));`,
  );
}
