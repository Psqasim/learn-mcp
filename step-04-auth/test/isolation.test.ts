// The tests that matter most in Step 04: one user can never reach another
// user's notes, and only an admin can call the admin tool.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { call, callTool, MEMBER_OF_A, signedInAs, USER_A, USER_B } from "./mcp-client";

const asA = signedInAs(USER_A);
const asB = signedInAs(USER_B);
const asMemberOfA = signedInAs(MEMBER_OF_A);

describe("user A cannot reach user B's notes (and back)", () => {
  it("lists only the caller's own notes", async () => {
    const a = await callTool(asA, "create_note", { account: "Karachi Foods", text: "A only: price list Friday." });
    const b = await callTool(asB, "create_note", { account: "Karachi Foods", text: "B only: call back Monday." });
    const aId = a.structuredContent.note.id;
    const bId = b.structuredContent.note.id;

    const aIds = (await callTool(asA, "list_notes", { limit: 50 })).structuredContent.notes.map((n: { id: string }) => n.id);
    const bIds = (await callTool(asB, "list_notes", { limit: 50 })).structuredContent.notes.map((n: { id: string }) => n.id);
    expect(aIds).toContain(aId);
    expect(aIds).not.toContain(bId);
    expect(bIds).toContain(bId);
    expect(bIds).not.toContain(aId);
  });

  it("answers another user's note id with 'not found', and leaves the note alone", async () => {
    const a = await callTool(asA, "create_note", { account: "Lahore Traders", text: "A's private note." });
    const aId = a.structuredContent.note.id;

    // "Not found", never "forbidden", so B can't even tell the note exists.
    const read = await callTool(asB, "get_note", { id: aId });
    expect(read.isError).toBe(true);
    expect(read.content[0].text).toContain("No note has the id");

    const del = await callTool(asB, "delete_note", { id: aId });
    expect(del.isError).toBe(true);
    expect(del.content[0].text).toContain("nothing was deleted");

    // A still has it.
    const stillThere = await callTool(asA, "get_note", { id: aId });
    expect(stillThere.structuredContent.note.text).toBe("A's private note.");
  });

  it("hides another user's note from resources/list and resources/read", async () => {
    const a = await callTool(asA, "create_note", { account: "Quetta Mart", text: "A's resource note." });
    const uri = `note://${a.structuredContent.note.id}`;

    const listedForB = await call(asB, "resources/list", {});
    expect(listedForB.result.resources.some((r: { uri: string }) => r.uri === uri)).toBe(false);

    const readByB = await call(asB, "resources/read", { uri });
    expect(readByB.error).toBeDefined();

    const readByA = await call(asA, "resources/read", { uri });
    expect(readByA.result.contents[0].text).toContain("A's resource note.");
  });

  it("keeps two users of the SAME company apart too (notes are per user)", async () => {
    const a = await callTool(asA, "create_note", { account: "Hyderabad Hub", text: "Admin A's own note." });
    const ids = (await callTool(asMemberOfA, "list_notes", { limit: 50 })).structuredContent.notes.map(
      (n: { id: string }) => n.id,
    );
    expect(ids).not.toContain(a.structuredContent.note.id);
  });

  it("stores notes under the caller's company and user prefix in KV", async () => {
    const a = await callTool(asA, "create_note", { account: "Sialkot Sports", text: "Key layout check." });
    const key = `org:${USER_A.orgId}:user:${USER_A.userId}:note:${a.structuredContent.note.id}`;
    expect(await env.NOTES.get(key)).not.toBeNull();
  });

  it("never takes a company or user id as tool input", async () => {
    const tools = (await call(asA, "tools/list", {})).result.tools;
    for (const tool of tools) {
      const fields = Object.keys(tool.inputSchema.properties ?? {});
      for (const forbidden of ["orgId", "organizationId", "userId", "companyId", "tenantId"]) {
        expect(fields).not.toContain(forbidden);
      }
    }
  });
});

describe("list_company_members is for admins only", () => {
  beforeAll(async () => {
    // Two people in company A: user A (admin) and user C (member).
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind(USER_A.userId, "Ayesha Admin", "ayesha@example.test", now, now),
      env.DB.prepare(
        `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind(MEMBER_OF_A.userId, "Bilal Member", "bilal@example.test", now, now),
      env.DB.prepare(`INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`).bind(
        USER_A.orgId,
        "Personal workspace",
        "personal-a",
        now,
      ),
      env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind(
        "m-a",
        USER_A.orgId,
        USER_A.userId,
        "admin",
        now,
      ),
      env.DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind(
        "m-c",
        USER_A.orgId,
        MEMBER_OF_A.userId,
        "member",
        now,
      ),
    ]);
  });

  it("refuses a member with a clear 403-style error", async () => {
    const result = await callTool(asMemberOfA, "list_company_members", {});
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("403");
    expect(result.content[0].text).toContain("only company admins");
  });

  it("lists an admin's company members by name and role, never by email", async () => {
    const result = await callTool(asA, "list_company_members", {});
    expect(result.isError).toBeFalsy();
    const members = result.structuredContent.members;
    expect(members.map((m: { name: string }) => m.name).sort()).toEqual(["Ayesha Admin", "Bilal Member"]);
    expect(JSON.stringify(result)).not.toContain("@");
  });

  it("shows an admin of another company none of company A's people", async () => {
    const result = await callTool(asB, "list_company_members", {});
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.members).toEqual([]);
  });
});
