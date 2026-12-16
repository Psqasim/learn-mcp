// The tenant module (src/tenant.ts): where the company, role and tier come
// from, the helpers that put the company into every name, and the negative
// cases: a removed member, a demoted admin and a tool call that tries to name
// another company.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  resolveTenant,
  tenantEnvelope,
  tenantKey,
  tenantObjectName,
  type TenantContext,
} from "../../src/tenant";
import { call, callTool, signedInAs, USER_A } from "../mcp-client";

const ORG_CLAIM = "http://localhost:8787/org";

// Claims as the verified token carries them: the user and the company.
function claims(userId: string, orgId: string) {
  return { sub: userId, [ORG_CLAIM]: orgId };
}

// A JSON-RPC answer that refused the call: either a protocol error or a tool
// error, and in both cases no data.
// `any`: the raw JSON-RPC body, whose shape differs between the two cases.
function wasRefused(body: any): boolean {
  if (body.error) return true;
  return body.result?.isError === true && body.result?.structuredContent === undefined;
}

beforeAll(async () => {
  // Two companies: t-shared (no tenant row, so shared) and t-ent (enterprise).
  // t-admin is admin of both; t-member is a member of t-shared only.
  const now = new Date().toISOString();
  const user = `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`;
  const org = `INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`;
  const member = `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`;
  await env.DB.batch([
    env.DB.prepare(user).bind("t-admin", "Tenant Admin", "t-admin@example.test", now, now),
    env.DB.prepare(user).bind("t-member", "Tenant Member", "t-member@example.test", now, now),
    env.DB.prepare(org).bind("t-shared", "Shared Co", "t-shared", now),
    env.DB.prepare(org).bind("t-ent", "Enterprise Co", "t-ent", now),
    env.DB.prepare(member).bind("tm-1", "t-shared", "t-admin", "admin", now),
    env.DB.prepare(member).bind("tm-2", "t-ent", "t-admin", "owner", now),
    env.DB.prepare(member).bind("tm-3", "t-shared", "t-member", "member", now),
    env.DB.prepare(`INSERT INTO tenant (org_id, tier) VALUES (?, ?)`).bind("t-ent", "enterprise"),
  ]);
});

describe("resolveTenant: company from the token, everything else from D1", () => {
  it("a company with no tenant row is on the shared tier", async () => {
    const ctx = await resolveTenant(env.DB, claims("t-member", "t-shared"), ORG_CLAIM);
    expect(ctx).toMatchObject({ orgId: "t-shared", userId: "t-member", role: "member", tier: "shared" });
  });

  it("every company is on the one shared tier, even one with an old enterprise row", async () => {
    const ctx = await resolveTenant(env.DB, claims("t-admin", "t-ent"), ORG_CLAIM);
    expect(ctx).toMatchObject({ orgId: "t-ent", userId: "t-admin", role: "admin", tier: "shared" });
  });

  it("the same person gets a different context per company: the token decides which", async () => {
    const shared = await resolveTenant(env.DB, claims("t-admin", "t-shared"), ORG_CLAIM);
    const other = await resolveTenant(env.DB, claims("t-admin", "t-ent"), ORG_CLAIM);
    expect(shared?.orgId).toBe("t-shared");
    expect(other?.orgId).toBe("t-ent");
    expect(shared?.role).toBe("admin");
  });

  it("a claim for a company the user doesn't belong to gets no context", async () => {
    expect(await resolveTenant(env.DB, claims("t-member", "t-ent"), ORG_CLAIM)).toBeNull();
  });

  it("every request gets its own request id", async () => {
    const first = await resolveTenant(env.DB, claims("t-member", "t-shared"), ORG_CLAIM);
    const second = await resolveTenant(env.DB, claims("t-member", "t-shared"), ORG_CLAIM);
    expect(first?.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(first?.requestId).not.toBe(second?.requestId);
  });
});

describe("a removed member and a demoted admin lose access on the next request", () => {
  it("removal: the member's very next request gets no context (index.ts answers 403)", async () => {
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('t-leaver', 'Leaver', 't-leaver@example.test', 1, ?, ?)`,
      ).bind(now, now),
      env.DB.prepare(
        `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('tm-leaver', 't-shared', 't-leaver', 'member', ?)`,
      ).bind(now),
    ]);
    expect(await resolveTenant(env.DB, claims("t-leaver", "t-shared"), ORG_CLAIM)).not.toBeNull();

    // An admin removes them. The token they hold is still valid, but:
    await env.DB.prepare(`DELETE FROM member WHERE id = 'tm-leaver'`).run();
    expect(await resolveTenant(env.DB, claims("t-leaver", "t-shared"), ORG_CLAIM)).toBeNull();
  });

  it("demotion: an admin made a member is refused the admin tool on the next call", async () => {
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('t-demoted', 'Demoted', 't-demoted@example.test', 1, ?, ?)`,
      ).bind(now, now),
      env.DB.prepare(
        `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('tm-demoted', 't-shared', 't-demoted', 'admin', ?)`,
      ).bind(now),
    ]);
    const before = (await resolveTenant(env.DB, claims("t-demoted", "t-shared"), ORG_CLAIM)) as TenantContext;
    expect(before.role).toBe("admin");
    const allowed = await callTool(signedInAs(before), "list_company_members", {});
    expect(allowed.isError).toBeFalsy();

    await env.DB.prepare(`UPDATE member SET role = 'member' WHERE id = 'tm-demoted'`).run();
    const after = (await resolveTenant(env.DB, claims("t-demoted", "t-shared"), ORG_CLAIM)) as TenantContext;
    expect(after.role).toBe("member");
    const refused = await callTool(signedInAs(after), "list_company_members", {});
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("403");
  });
});

describe("no tool lets the caller name a company", () => {
  it("every tool's input schema forbids extra arguments", async () => {
    const tools = (await call(signedInAs(USER_A), "tools/list", {})).result.tools;
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });

  it("a call that adds org_id, orgId or userId is refused, not quietly run for the caller", async () => {
    const asA = signedInAs(USER_A);
    // The same call without the extra argument works, so the refusal below is
    // about the extra argument and nothing else.
    const control = await call(asA, "tools/call", { name: "list_orders", arguments: {} });
    expect(control.result?.isError).toBeFalsy();

    for (const extra of [{ org_id: "org-b" }, { orgId: "org-b" }, { userId: "user-b" }]) {
      const body = await call(asA, "tools/call", { name: "list_orders", arguments: extra });
      expect(wasRefused(body), JSON.stringify(extra)).toBe(true);
      expect(JSON.stringify(body)).not.toContain("Zeta"); // company B's private customer
    }
    const schemaCall = await call(asA, "tools/call", { name: "describe_schema", arguments: { org_id: "org-b" } });
    expect(wasRefused(schemaCall)).toBe(true);
  });
});

describe("tenant names always start with the company", () => {
  const ctx: TenantContext = { orgId: "org-a", userId: "user-a", role: "admin", tier: "shared", requestId: "r-1" };

  it("tenantKey builds org:<orgId>:<parts>", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:org-a:settings");
    expect(tenantKey(ctx, "cache", "top_customers")).toBe("org:org-a:cache:top_customers");
  });

  it("tenantKey refuses a key with no part or an empty part", () => {
    expect(() => tenantKey(ctx)).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
  });

  it("tenantObjectName names a per-user object inside its company", () => {
    expect(tenantObjectName(ctx)).toBe("org:org-a:user:user-a");
  });

  it("the envelope carries company, user and request id, but not role or tier", () => {
    expect(tenantEnvelope(ctx)).toEqual({ orgId: "org-a", userId: "user-a", requestId: "r-1" });
  });
});
