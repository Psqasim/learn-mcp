// The CIMD guard: which client_id URLs we accept, and how carefully we fetch
// them. The network is replaced with a fake fetch, so these tests never call
// claude.ai or chatgpt.com.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource, isAllowedClientIdUrl } from "../src/cimd-fetch";

const CHATGPT_CLIENT = "https://chatgpt.com/oauth/client.json";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isAllowedClientIdUrl", () => {
  it("accepts Claude's and ChatGPT's metadata URLs", () => {
    expect(isAllowedClientIdUrl(CHATGPT_CLIENT)).toBe(true);
    expect(isAllowedClientIdUrl("https://claude.ai/oauth/claude-code-client-metadata")).toBe(true);
  });

  it("refuses other hosts, plain HTTP, ports, credentials and junk", () => {
    expect(isAllowedClientIdUrl("https://attacker.example/client.json")).toBe(false);
    expect(isAllowedClientIdUrl("https://chatgpt.com.attacker.example/client.json")).toBe(false);
    expect(isAllowedClientIdUrl("http://chatgpt.com/oauth/client.json")).toBe(false);
    expect(isAllowedClientIdUrl("https://chatgpt.com:8443/oauth/client.json")).toBe(false);
    expect(isAllowedClientIdUrl("https://user:pass@chatgpt.com/oauth/client.json")).toBe(false);
    expect(isAllowedClientIdUrl("not a url")).toBe(false);
  });
});

describe("fetchClientMetadataResource", () => {
  it("fetches a small document over HTTPS without following redirects", async () => {
    const fake = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"client_name":"ChatGPT"}', { status: 200 }));

    const response = await fetchClientMetadataResource(CHATGPT_CLIENT);
    expect(await response.json()).toEqual({ client_name: "ChatGPT" });
    expect(fake).toHaveBeenCalledOnce();
    expect(fake.mock.calls[0]![1]).toMatchObject({ method: "GET", redirect: "manual" });
  });

  it("refuses plain HTTP and methods other than GET or HEAD without making a request", async () => {
    const fake = vi.spyOn(globalThis, "fetch");
    await expect(fetchClientMetadataResource("http://chatgpt.com/oauth/client.json")).rejects.toThrow("HTTPS");
    await expect(fetchClientMetadataResource(CHATGPT_CLIENT, { method: "POST" })).rejects.toThrow("GET and HEAD");
    expect(fake).not.toHaveBeenCalled();
  });

  it("refuses a redirect instead of following it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://internal.example/secret" } }),
    );
    await expect(fetchClientMetadataResource(CHATGPT_CLIENT)).rejects.toThrow("redirects are refused");
  });

  it("refuses a document that announces more than 64 KB", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("{}", { status: 200, headers: { "content-length": String(1_000_000) } }),
    );
    await expect(fetchClientMetadataResource(CHATGPT_CLIENT)).rejects.toThrow("too large");
  });

  it("stops reading a body that grows past 64 KB without announcing its size", async () => {
    let chunksSent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksSent++;
        controller.enqueue(new Uint8Array(16 * 1024)); // 16 KB per chunk, forever
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(endless, { status: 200 }));

    await expect(fetchClientMetadataResource(CHATGPT_CLIENT)).rejects.toThrow("too large");
    // It stopped after just over 64 KB, not after reading everything.
    expect(chunksSent).toBeLessThanOrEqual(7);
  });
});
