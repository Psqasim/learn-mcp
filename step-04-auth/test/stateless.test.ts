import { describe, expect, it } from "vitest";
import { call, callTool as callToolAs, signedInAs, USER_A } from "./mcp-client";

// Since Step 04, /mcp needs a signed-in user: these tests run as user A.
const asA = signedInAs(USER_A);
const callTool = (name: string, args: Record<string, unknown>) => callToolAs(asA, name, args);

// A schema failure may come back as a JSON-RPC error or as an isError result.
function isRejected(result: any): boolean {
  return result.error !== undefined || result.isError === true;
}

// A valid UUID that no note will ever have.
const MISSING_ID = "00000000-0000-4000-8000-000000000000";

describe("learn-mcp-step-04 notes tools", () => {
  it("lists the notes tools and the admin tool with the right safety annotations", async () => {
    const body = await call(asA, "tools/list", {});
    const tools = Object.fromEntries(
      body.result.tools.map((tool: { name: string; annotations: unknown }) => [tool.name, tool.annotations]),
    );

    expect(Object.keys(tools).sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_company_members",
      "list_notes",
    ]);
    expect(tools.list_company_members).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tools.list_notes).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tools.get_note).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tools.create_note).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(tools.delete_note).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it("creates, reads, lists and deletes a note through KV", async () => {
    const created = await callTool("create_note", {
      account: "Karachi Foods",
      text: "Called Ali, wants a price list on Friday.",
    });
    expect(created.isError).toBeFalsy();
    const id: string = created.structuredContent.note.id;

    const read = await callTool("get_note", { id });
    expect(read.structuredContent.note).toMatchObject({
      id,
      account: "Karachi Foods",
      text: "Called Ali, wants a price list on Friday.",
    });

    // The account filter is not case-sensitive.
    const listed = await callTool("list_notes", { account: "karachi foods" });
    expect(listed.structuredContent.notes.map((n: { id: string }) => n.id)).toContain(id);

    const deleted = await callTool("delete_note", { id });
    expect(deleted.structuredContent.deleted.id).toBe(id);

    const afterDelete = await callTool("get_note", { id });
    expect(afterDelete.isError).toBe(true);
  });

  it("filters list_notes by account and respects the limit", async () => {
    await callTool("create_note", { account: "Lahore Traders", text: "Wants 50 cartons." });
    await callTool("create_note", { account: "Lahore Traders", text: "Paid the last invoice." });
    await callTool("create_note", { account: "Quetta Mart", text: "New store opening in March." });

    const lahore = await callTool("list_notes", { account: "Lahore Traders", limit: 1 });
    expect(lahore.structuredContent.total).toBe(2);
    expect(lahore.structuredContent.notes).toHaveLength(1);
    expect(lahore.structuredContent.notes[0].account).toBe("Lahore Traders");
  });

  it("returns recoverable errors that point to list_notes", async () => {
    const missing = await callTool("get_note", { id: MISSING_ID });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain("list_notes");

    const missingDelete = await callTool("delete_note", { id: MISSING_ID });
    expect(missingDelete.isError).toBe(true);
    expect(missingDelete.content[0].text).toContain("nothing was deleted");
  });

  it("rejects bad input before any tool runs", async () => {
    expect(isRejected(await callTool("get_note", { id: "not-a-uuid" }))).toBe(true);
    expect(isRejected(await callTool("create_note", { account: "", text: "Hi" }))).toBe(true);
    expect(isRejected(await callTool("create_note", { account: "Acme", text: "" }))).toBe(true);
    expect(isRejected(await callTool("list_notes", { limit: 99 }))).toBe(true);
  });

  it("keeps no state in memory: 20 concurrent creates each get their own id and text", async () => {
    const texts = Array.from({ length: 20 }, (_, i) => `Follow-up number ${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same Worker.
    const results = await Promise.all(
      texts.map((text) => callTool("create_note", { account: "Concurrency Test", text })),
    );

    const ids = results.map((r) => r.structuredContent.note.id);
    expect(new Set(ids).size).toBe(20);
    results.forEach((r, i) => expect(r.structuredContent.note.text).toBe(texts[i]));

    // Every note really reached KV, not just the reply.
    const listed = await callTool("list_notes", { account: "Concurrency Test", limit: 50 });
    expect(listed.structuredContent.total).toBe(20);
  });
});
