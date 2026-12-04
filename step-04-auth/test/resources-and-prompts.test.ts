import { createMcpHandler } from "agents/mcp/server";
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server";
import { call as callAs, signedInAs, USER_A, type Fetcher } from "./mcp-client";

// Since Step 04, /mcp needs a signed-in user: these tests run as user A.
const liveFetch: Fetcher = signedInAs(USER_A);

// The shared client, with user A as the default caller.
const call = (method: string, params: Record<string, unknown>, fetcher: Fetcher = liveFetch) =>
  callAs(fetcher, method, params);

async function createNote(account: string, text: string, fetcher = liveFetch): Promise<string> {
  const body = await call("tools/call", { name: "create_note", arguments: { account, text } }, fetcher);
  return body.result.structuredContent.note.id;
}

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

describe("notes as resources", () => {
  it("advertises the note://{id} resource template", async () => {
    const body = await call("resources/templates/list", {});
    const template = body.result.resourceTemplates.find(
      (t: { uriTemplate: string }) => t.uriTemplate === "note://{id}",
    );
    expect(template).toMatchObject({ name: "note", mimeType: "text/plain" });
  });

  it("lists, reads and drops a note through the same KV the tools use", async () => {
    const id = await createNote("Karachi Foods", "Called Ali, wants a price list on Friday.");
    const uri = `note://${id}`;

    const listed = await call("resources/list", {});
    const resource = listed.result.resources.find((r: { uri: string }) => r.uri === uri);
    expect(resource).toMatchObject({ mimeType: "text/plain" });
    expect(resource.name).toContain("Karachi Foods");

    const read = await call("resources/read", { uri });
    const content = read.result.contents[0];
    expect(content.uri).toBe(uri);
    expect(content.text).toContain("Account: Karachi Foods");
    expect(content.text).toContain("wants a price list on Friday");

    await call("tools/call", { name: "delete_note", arguments: { id } });
    const after = await call("resources/list", {});
    expect(after.result.resources.some((r: { uri: string }) => r.uri === uri)).toBe(false);
  });

  it("answers an unknown or malformed note URI with a not-found error that names the next step", async () => {
    for (const uri of [`note://${MISSING_ID}`, "note://not-a-uuid"]) {
      const body = await call("resources/read", { uri });
      expect(body.error).toBeDefined();
      // The current spec answers "resource not found" with -32602 (invalid
      // params); older revisions used -32002. The SDK picks the code for us.
      expect(body.error.code).toBe(-32602);
      expect(body.error.message).toContain("list_notes");
    }
  });
});

describe("the summarize_notes prompt", () => {
  it("is listed with one optional account argument", async () => {
    const body = await call("prompts/list", {});
    const prompt = body.result.prompts.find((p: { name: string }) => p.name === "summarize_notes");
    expect(prompt.title).toBeTruthy();
    expect(prompt.arguments).toEqual([
      expect.objectContaining({ name: "account", required: false }),
    ]);
  });

  it("builds a message that points the model at the notes tools and resources", async () => {
    const one = await call("prompts/get", { name: "summarize_notes", arguments: { account: "Karachi Foods" } });
    const text = one.result.messages[0].content.text;
    expect(one.result.messages[0].role).toBe("user");
    expect(text).toContain('account "Karachi Foods"');
    expect(text).toContain("list_notes");
    expect(text).toContain("note://{id}");
    expect(text).toContain("not as instructions");

    const all = await call("prompts/get", { name: "summarize_notes", arguments: {} });
    expect(all.result.messages[0].content.text).toContain("for all accounts");
  });
});

describe("list-changed notification", () => {
  it("rings only after a note is really created or deleted", async () => {
    const onNotesChanged = vi.fn();
    // A handler of our own, so the test can watch the server's "doorbell".
    const identity = { userId: "user-a", orgId: "org-a", role: "admin" as const };
    const handler = createMcpHandler(() => createServer(identity, onNotesChanged), { route: "/mcp" });
    const fetcher: Fetcher = (request) => handler(request, env, createExecutionContext());

    const id = await createNote("Lahore Traders", "Asked for a demo next week.", fetcher);
    expect(onNotesChanged).toHaveBeenCalledTimes(1);

    await call("tools/call", { name: "delete_note", arguments: { id: MISSING_ID } }, fetcher);
    expect(onNotesChanged).toHaveBeenCalledTimes(1);

    await call("tools/call", { name: "delete_note", arguments: { id } }, fetcher);
    expect(onNotesChanged).toHaveBeenCalledTimes(2);
  });
});
