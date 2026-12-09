// The company tools: settings (Neon + KV cache), list_my_companies,
// invite_member and remove_member. Each is checked for the right answer,
// for admin-only refusals, and for staying inside the caller's company.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import { resolveTenant, type TenantContext } from "../../src/tenant";
import { callTool, signedInAs } from "../mcp-client";

function ctx(orgId: string, userId: string, role: TenantContext["role"], tier: TenantContext["tier"] = "shared") {
  return { orgId, userId, role, tier, requestId: `test-${userId}` } satisfies TenantContext;
}

// Settings use their own companies, so no other test file's counts change.
const SET_ADMIN = ctx("ct-org-s1", "ct-user-s1admin", "admin");
const SET_MEMBER = ctx("ct-org-s1", "ct-user-s1member", "member");
const OTHER_ADMIN = ctx("ct-org-s2", "ct-user-s2admin", "admin");
const ENT_ADMIN = ctx("ct-org-ent", "ct-user-entadmin", "admin", "enterprise");

// Members: one company with an admin and two members, and one other company.
const M_ADMIN = ctx("ct-org-m1", "ct-user-madmin1", "admin");
const M_MEMBER = ctx("ct-org-m1", "ct-user-mmember1", "member");
const OUTSIDER = ctx("ct-org-m2", "ct-user-outsider", "admin");

beforeAll(async () => {
  const now = new Date().toISOString();
  const user = `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`;
  const org = `INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`;
  const member = `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`;
  await env.DB.batch([
    env.DB.prepare(user).bind("ct-user-madmin1", "Maryam Admin", "maryam@example.test", now, now),
    env.DB.prepare(user).bind("ct-user-mmember1", "Usman Member", "usman@example.test", now, now),
    env.DB.prepare(user).bind("ct-user-mleaver1", "Leaving Member", "leaver@example.test", now, now),
    env.DB.prepare(user).bind("ct-user-outsider", "Other Company", "outsider@example.test", now, now),
    env.DB.prepare(org).bind("ct-org-m1", "Maryam Traders", "ct-org-m1", now),
    env.DB.prepare(org).bind("ct-org-m2", "Other Wholesale", "ct-org-m2", now),
    env.DB.prepare(member).bind("ctm-1", "ct-org-m1", "ct-user-madmin1", "admin", now),
    env.DB.prepare(member).bind("ctm-2", "ct-org-m1", "ct-user-mmember1", "member", now),
    env.DB.prepare(member).bind("ctm-3", "ct-org-m1", "ct-user-mleaver1", "member", now),
    env.DB.prepare(member).bind("ctm-4", "ct-org-m2", "ct-user-outsider", "admin", now),
    // The admin of ct-org-m1 is also a member of ct-org-m2: two companies.
    env.DB.prepare(member).bind("ctm-5", "ct-org-m2", "ct-user-madmin1", "member", now),
  ]);
});

describe("company settings", () => {
  it("a company with no settings row gets the defaults, then the cached copy", async () => {
    const first = await callTool(signedInAs(SET_ADMIN), "get_company_settings", {});
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent).toEqual({
      settings: { currency: "PKR", fiscalYearStart: 7, salesThreshold: "0.00", monthlyTarget: "0.00", updatedAt: null },
      source: "database",
    });
    const second = await callTool(signedInAs(SET_ADMIN), "get_company_settings", {});
    expect(second.structuredContent.source).toBe("cache");
  });

  it("the cache key starts with the company: org:<orgId>:settings", async () => {
    await callTool(signedInAs(OTHER_ADMIN), "get_company_settings", {});
    expect(await env.SETTINGS.get("org:ct-org-s2:settings", "json")).toMatchObject({ currency: "PKR" });
  });

  it("a member can read the settings but not change them (403)", async () => {
    const read = await callTool(signedInAs(SET_MEMBER), "get_company_settings", {});
    expect(read.isError).toBeFalsy();
    const write = await callTool(signedInAs(SET_MEMBER), "update_company_settings", { currency: "USD" });
    expect(write.isError).toBe(true);
    expect(write.content[0].text).toContain("403");
  });

  it("an admin's change is saved, clears the cache, and reaches no other company", async () => {
    await callTool(signedInAs(SET_ADMIN), "get_company_settings", {}); // fill the cache
    const saved = await callTool(signedInAs(SET_ADMIN), "update_company_settings", {
      currency: "USD",
      salesThreshold: 50000,
    });
    expect(saved.isError).toBeFalsy();
    expect(saved.structuredContent.settings).toMatchObject({ currency: "USD", fiscalYearStart: 7, salesThreshold: "50000.00" });
    expect(await env.SETTINGS.get("org:ct-org-s1:settings")).toBeNull();

    const reread = await callTool(signedInAs(SET_ADMIN), "get_company_settings", {});
    expect(reread.structuredContent).toMatchObject({ source: "database", settings: { currency: "USD" } });

    // Another company still has its own (default) settings.
    await env.SETTINGS.delete("org:ct-org-s2:settings");
    const other = await callTool(signedInAs(OTHER_ADMIN), "get_company_settings", {});
    expect(other.structuredContent.settings.currency).toBe("PKR");
  });

  it("a damaged cached copy is ignored, not shown to the model", async () => {
    await env.SETTINGS.put("org:ct-org-s2:settings", JSON.stringify({ currency: "<script>" }));
    const result = await callTool(signedInAs(OTHER_ADMIN), "get_company_settings", {});
    expect(result.structuredContent).toMatchObject({ source: "database", settings: { currency: "PKR" } });
  });

  it("refuses an empty change and a badly written currency", async () => {
    for (const args of [{}, { currency: "usd" }, { fiscalYearStart: 13 }, { salesThreshold: -1 }]) {
      const result = await callTool(signedInAs(SET_ADMIN), "update_company_settings", args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }
  });

  it("row-level security: company A can neither read nor write company B's settings row", async () => {
    await callTool(signedInAs(SET_ADMIN), "update_company_settings", { fiscalYearStart: 1 });
    const seen = await forTenant(OTHER_ADMIN, async (db) =>
      (await db.query("SELECT count(*)::int AS n FROM sales.company_settings WHERE org_id = 'ct-org-s1'")).rows[0].n,
    );
    expect(seen).toBe(0);

    const code = await forTenant(OTHER_ADMIN, (db) =>
      db.query("UPDATE sales.company_settings SET currency = 'EUR' WHERE org_id = 'ct-org-s1'"),
    ).then(
      (result) => `updated ${result.rowCount}`,
      (error) => (error as { code?: string }).code,
    );
    expect(code).toBe("updated 0"); // the row is invisible to B, so nothing matches

    const insert = await forTenant(OTHER_ADMIN, (db) =>
      db.query("INSERT INTO sales.company_settings (org_id, updated_by) VALUES ('ct-org-s1', 'x')"),
    ).then(
      () => "inserted",
      (error) => (error as { code?: string }).code,
    );
    expect(insert).toBe("42501"); // WITH CHECK refuses a row for another company
  });

  it("the connector can't delete a settings row", async () => {
    const code = await forTenant(SET_ADMIN, (db) => db.query("DELETE FROM sales.company_settings")).then(
      () => "deleted",
      (error) => (error as { code?: string }).code,
    );
    expect(code).toBe("42501");
  });

  it("an enterprise company's settings are saved in its own database only", async () => {
    const saved = await callTool(signedInAs(ENT_ADMIN), "update_company_settings", { currency: "AED" });
    expect(saved.isError).toBeFalsy();

    const inDedicated = await forTenant(ENT_ADMIN, async (db) =>
      (await db.query("SELECT currency FROM sales.company_settings WHERE org_id = $1", [ENT_ADMIN.orgId])).rows,
    );
    expect(inDedicated).toEqual([{ currency: "AED" }]);

    // Asked for in the shared database, as the same company: nothing there.
    const inShared = await forTenant({ orgId: ENT_ADMIN.orgId, tier: "shared" }, async (db) =>
      (await db.query("SELECT currency FROM sales.company_settings WHERE org_id = $1", [ENT_ADMIN.orgId])).rows,
    );
    expect(inShared).toEqual([]);
  });
});

describe("list_my_companies", () => {
  it("lists only the caller's own companies, marks this connection's one, and shows no ids", async () => {
    const result = await callTool(signedInAs(M_ADMIN), "list_my_companies", {});
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.companies).toEqual([
      { name: "Maryam Traders", role: "admin", current: true },
      { name: "Other Wholesale", role: "member", current: false },
    ]);
    expect(JSON.stringify(result)).not.toContain("ct-org-");
  });

  it("someone in one company sees just that one", async () => {
    const result = await callTool(signedInAs(OUTSIDER), "list_my_companies", {});
    expect(result.structuredContent.companies).toEqual([{ name: "Other Wholesale", role: "admin", current: true }]);
  });
});

describe("invite_member", () => {
  it("a member can't invite (403)", async () => {
    const result = await callTool(signedInAs(M_MEMBER), "invite_member", { email: "new@example.test" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("403");
  });

  it("an admin's invitation is for their own company, pending, and comes back as a link", async () => {
    const result = await callTool(signedInAs(M_ADMIN), "invite_member", { email: "New.Person@Example.test", role: "member" });
    expect(result.isError).toBeFalsy();
    const id = result.structuredContent.invitationLink.split("/invite/")[1];
    const row = await env.DB.prepare("SELECT organizationId, email, role, status, inviterId FROM invitation WHERE id = ?")
      .bind(id)
      .first();
    expect(row).toEqual({
      organizationId: "ct-org-m1",
      email: "new.person@example.test",
      role: "member",
      status: "pending",
      inviterId: "ct-user-madmin1",
    });
    expect(result.content[0].text).not.toContain("@");
  });

  it("refuses a second open invitation for the same address, and an existing member", async () => {
    const again = await callTool(signedInAs(M_ADMIN), "invite_member", { email: "new.person@example.test" });
    expect(again.isError).toBe(true);
    expect(again.content[0].text).toContain("already an open invitation");

    const existing = await callTool(signedInAs(M_ADMIN), "invite_member", { email: "usman@example.test" });
    expect(existing.isError).toBe(true);
    expect(existing.content[0].text).toContain("already a member");
  });

  it("two invitations for the same address at the same moment create only one", async () => {
    const email = "race.person@example.test";
    const results = await Promise.all([
      callTool(signedInAs(M_ADMIN), "invite_member", { email }),
      callTool(signedInAs(M_ADMIN), "invite_member", { email }),
    ]);
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    const { results: rows } = await env.DB.prepare(
      "SELECT id FROM invitation WHERE organizationId = ? AND email = ? AND status = 'pending'",
    )
      .bind("ct-org-m1", email)
      .all();
    expect(rows).toHaveLength(1);
  });

  it("another company may invite the same address to its own company", async () => {
    const result = await callTool(signedInAs(OUTSIDER), "invite_member", { email: "new.person@example.test" });
    expect(result.isError).toBeFalsy();
  });
});

describe("remove_member", () => {
  it("a member can't remove anyone (403)", async () => {
    const result = await callTool(signedInAs(M_MEMBER), "remove_member", { userRef: "ct-user-mleaver1" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("403");
  });

  it("an admin can't remove themselves", async () => {
    const result = await callTool(signedInAs(M_ADMIN), "remove_member", { userRef: "ct-user-madmin1" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("can't remove yourself");
  });

  it("an admin can't remove someone from another company, even with their exact reference", async () => {
    const result = await callTool(signedInAs(M_ADMIN), "remove_member", { userRef: "ct-user-outsider" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("No member of your company");
    const stillThere = await env.DB.prepare("SELECT 1 FROM member WHERE id = 'ctm-4'").first();
    expect(stillThere).not.toBeNull();
  });

  it("a removed member is refused on their next request", async () => {
    const ORG_CLAIM = "http://localhost:8787/org";
    const claims = { sub: "ct-user-mleaver1", [ORG_CLAIM]: "ct-org-m1" };
    expect(await resolveTenant(env.DB, claims, ORG_CLAIM)).not.toBeNull();

    const result = await callTool(signedInAs(M_ADMIN), "remove_member", { userRef: "ct-user-mleaver1" });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.removed).toEqual({ name: "Leaving Member", role: "member" });

    expect(await resolveTenant(env.DB, claims, ORG_CLAIM)).toBeNull();
  });
});
