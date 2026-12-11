// The lock on the door: /mcp without a valid token gets 401 plus the discovery
// header that starts sign-in, and the identity helpers refuse bad input.
import { env, exports } from "cloudflare:workers";
import { generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { isAllowedRedirectUri } from "../src/client-policy";
import { consentPage, escapeHtml } from "../src/pages";
import { resolveTenant, tenantFromContext } from "../src/tenant";
import { PROTOCOL_VERSION } from "./mcp-client";

function mcpRequest(headers: Record<string, string> = {}): Request {
  return new Request("http://localhost:8787/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": "tools/list",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
}

describe("/mcp is behind sign-in", () => {
  it("answers a request with no token with 401 and a WWW-Authenticate discovery header", async () => {
    const response = await exports.default!.fetch(mcpRequest());
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain("resource_metadata");
  });

  it("answers a garbage token with 401", async () => {
    const response = await exports.default!.fetch(mcpRequest({ authorization: "Bearer not-a-real-token" }));
    expect(response.status).toBe(401);
  });

  it("answers a well-formed token signed with someone else's key with 401", async () => {
    // Everything looks right (our issuer, our /mcp audience, a company claim,
    // not expired) except the signature, which comes from an attacker's key.
    const { privateKey } = await generateKeyPair("RS256");
    const forged = await new SignJWT({ "http://localhost:8787/org": "org-a", scope: "openid" })
      .setProtectedHeader({ alg: "RS256", typ: "at+jwt", kid: "attacker-key" })
      .setIssuer("http://localhost:8787/api/auth")
      .setAudience("http://localhost:8787/mcp")
      .setSubject("user-a")
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);

    const response = await exports.default!.fetch(mcpRequest({ authorization: `Bearer ${forged}` }));
    expect(response.status).toBe(401);
  });

  it("publishes protected-resource metadata that points at our auth server", async () => {
    const response = await exports.default!.fetch("http://localhost:8787/.well-known/oauth-protected-resource/mcp");
    expect(response.status).toBe(200);
    const metadata: { resource: string; authorization_servers: string[] } = await response.json();
    expect(metadata.resource).toBe("http://localhost:8787/mcp");
    expect(metadata.authorization_servers.length).toBeGreaterThan(0);
  });

  it("serves the sign-in and consent pages without putting URL text into the HTML", async () => {
    const signIn = await exports.default!.fetch("http://localhost:8787/sign-in?x=<script>alert(1)</script>");
    expect(signIn.status).toBe(200);
    const signInHtml = await signIn.text();
    expect(signInHtml).not.toContain("<script>alert(1)");
    // After Google, the page sends people back to OUR authorize step (a
    // relative path), so the OAuth flow continues to consent.
    expect(signInHtml).toContain('"/api/auth/oauth2/authorize?"');

    const consent = await exports.default!.fetch("http://localhost:8787/consent?client_id=<img src=x>");
    const html = await consent.text();
    expect(html).not.toContain("<img src=x>");
    expect(consent.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");

    // An unsigned or changed consent link offers no Allow button at all.
    expect(html).toContain("isn't valid");
    expect(html).not.toContain('id="allow"');
  });
});

describe("who may receive a token", () => {
  it("sends tokens back only to Claude, ChatGPT or localhost", () => {
    expect(isAllowedRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isAllowedRedirectUri("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost:6274/oauth/callback")).toBe(true);

    expect(isAllowedRedirectUri("https://attacker.example/callback")).toBe(false);
    expect(isAllowedRedirectUri("https://claude.ai.attacker.example/callback")).toBe(false);
    expect(isAllowedRedirectUri("http://claude.ai/api/mcp/auth_callback")).toBe(false);
    expect(isAllowedRedirectUri("https://user:pass@claude.ai/cb")).toBe(false);
    expect(isAllowedRedirectUri("not a url")).toBe(false);
  });

  it("names the app, the return host and the signed-in account (escaped) on the consent page", async () => {
    const page = consentPage({
      appName: "Claude",
      redirectHost: "claude.ai",
      scope: "openid profile",
      signedInAs: "<b>Ayesha</b>",
    });
    const html = await page.text();
    expect(html).toContain("Allow Claude to use your sales data?");
    // create_order writes, so the page says so; nothing changes or deletes existing rows.
    expect(html).toContain("<strong>record new orders</strong>");
    expect(html).toContain("It can't change or delete existing sales data.");
    expect(html).toContain("<strong>invite or remove members</strong>");
    // add_policy_document replaces a document's text, so the page says that too.
    expect(html).toContain("<strong>add or replace policy documents</strong>");
    expect(html).toContain("its old text is removed");
    expect(html).toContain("<strong>claude.ai</strong>");
    expect(html).toContain("signed in as <strong>&lt;b&gt;Ayesha&lt;/b&gt;</strong>");
    expect(html).toContain('id="allow"');
  });

  it("escapes an app name before it reaches the consent page", () => {
    expect(escapeHtml(`<script>"x" & 'y'</script>`)).toBe(
      "&lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/script&gt;",
    );
  });
});

describe("tenant helpers", () => {
  const ORG_CLAIM = "http://localhost:8787/org";

  it("resolves a member's tenant context from token claims plus the role in D1", async () => {
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u-owner', 'Owner', 'o@example.test', 1, ?, ?)`,
      ).bind(now, now),
      env.DB.prepare(`INSERT INTO organization (id, name, slug, createdAt) VALUES ('org-x', 'Personal workspace', 'personal-x', ?)`).bind(now),
      env.DB.prepare(
        `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-owner', 'org-x', 'u-owner', 'owner', ?)`,
      ).bind(now),
    ]);

    // An owner counts as an admin; no tenant row means the shared tier.
    expect(await resolveTenant(env.DB, { sub: "u-owner", [ORG_CLAIM]: "org-x" }, ORG_CLAIM, "req-1")).toEqual({
      orgId: "org-x",
      userId: "u-owner",
      role: "admin",
      tier: "shared",
      requestId: "req-1",
    });

    // Not a member of that company (removed, or a forged claim): no context.
    expect(await resolveTenant(env.DB, { sub: "u-owner", [ORG_CLAIM]: "org-other" }, ORG_CLAIM)).toBeNull();
    // No company claim at all: no context.
    expect(await resolveTenant(env.DB, { sub: "u-owner" }, ORG_CLAIM)).toBeNull();
  });

  it("refuses to build a server when no tenant context came with the request", () => {
    expect(() => tenantFromContext()).toThrow("No verified tenant context");
  });
});
