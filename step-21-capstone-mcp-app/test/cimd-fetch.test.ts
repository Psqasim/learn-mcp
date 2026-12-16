// The careful fetch for Client ID Metadata Documents (src/cimd-fetch.ts), with
// the network replaced by a fake: redirects are refused, but 304 Not Modified,
// the answer to Better Auth's "has it changed?" check, must get through.
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/cimd-fetch";

const URL_OF_DOCUMENT = "https://chatgpt.com/oauth/client.json";

function fakeFetch(response: Response) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
}

afterEach(() => vi.restoreAllMocks());

describe("fetchClientMetadataResource", () => {
  it("returns a normal document", async () => {
    fakeFetch(new Response('{"client_id":"x"}', { status: 200, headers: { "content-type": "application/json" } }));
    const response = await fetchClientMetadataResource(URL_OF_DOCUMENT, {});
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"client_id":"x"}');
  });

  it("lets 304 Not Modified through, with its headers, so a cached document can be reused", async () => {
    const spy = fakeFetch(new Response(null, { status: 304, headers: { etag: 'W/"abc"', "cache-control": "public, max-age=300" } }));
    const response = await fetchClientMetadataResource(URL_OF_DOCUMENT, {
      headers: new Headers({ "If-None-Match": 'W/"abc"' }),
    });
    expect(response.status).toBe(304);
    expect(response.headers.get("etag")).toBe('W/"abc"');
    // The conditional header was passed on, and redirects are never followed.
    const init = spy.mock.calls[0]![1] as RequestInit;
    expect(new Headers(init.headers).get("If-None-Match")).toBe('W/"abc"');
    expect(init.redirect).toBe("manual");
  });

  it("still refuses a real redirect", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      fakeFetch(new Response(null, { status, headers: { location: "https://elsewhere.example/doc.json" } }));
      await expect(fetchClientMetadataResource(URL_OF_DOCUMENT, {})).rejects.toThrow(/redirects are refused/);
      vi.restoreAllMocks();
    }
  });

  it("refuses a document announced as too large, and any method but GET or HEAD", async () => {
    fakeFetch(new Response("{}", { status: 200, headers: { "content-length": String(1024 * 1024) } }));
    await expect(fetchClientMetadataResource(URL_OF_DOCUMENT, {})).rejects.toThrow(/too large/);
    await expect(fetchClientMetadataResource(URL_OF_DOCUMENT, { method: "POST" })).rejects.toThrow(/GET and HEAD/);
  });

  it("refuses a URL that is not HTTPS", async () => {
    await expect(fetchClientMetadataResource("http://chatgpt.com/oauth/client.json", {})).rejects.toThrow(/HTTPS/);
  });
});
