// Embedding code that needs no database and no network: the vector check that
// fails loudly, the offline test embedder, the passage splitter and the REST
// helper (with a fake fetch). Plus src/embed.ts, which in tests uses the test
// embedder because vitest.config.ts sets EMBEDDER=test.
import { describe, expect, it } from "vitest";
import {
  EMBEDDING_DIMENSIONS,
  checkVectors,
  embedViaRest,
  policyTitle,
  splitPolicy,
  testEmbed,
  testEmbedOne,
} from "../lib/embedding.mjs";
import { embed } from "../src/embed";

const cosine = (a: number[], b: number[]) => a.reduce((sum, n, i) => sum + n * (b[i] ?? 0), 0);
const vectorOf = (n: number) => new Array(n).fill(0.5);

describe("checkVectors fails loudly unless every vector has 1,024 numbers", () => {
  it("accepts the AI binding's { data } shape and a bare list", () => {
    expect(checkVectors({ data: [vectorOf(1024)] }, 1)).toHaveLength(1);
    expect(checkVectors([vectorOf(1024), vectorOf(1024)], 2)).toHaveLength(2);
  });

  it("refuses a vector of the wrong length (the vector(1024) column would refuse it too)", () => {
    expect(() => checkVectors({ data: [vectorOf(768)] }, 1)).toThrow(/768 numbers, expected 1024/);
  });

  it("refuses the wrong number of vectors", () => {
    expect(() => checkVectors({ data: [vectorOf(1024)] }, 2)).toThrow(/Expected 2 vector/);
  });

  it("refuses a shape it doesn't know, and values that aren't finite numbers", () => {
    expect(() => checkVectors({ result: "nope" }, 1)).toThrow(/unexpected shape/);
    expect(() => checkVectors(null, 1)).toThrow(/unexpected shape/);
    const bad = vectorOf(1024);
    bad[3] = Number.NaN;
    expect(() => checkVectors([bad], 1)).toThrow(/not a finite number/);
  });
});

describe("the offline test embedder", () => {
  it("is deterministic and returns 1,024 unit-length numbers", () => {
    const [a] = testEmbed(["Unopened items may be returned within 14 days"]);
    const [b] = testEmbed(["Unopened items may be returned within 14 days"]);
    expect(a).toEqual(b);
    expect(a).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(cosine(a!, a!)).toBeCloseTo(1, 6);
  });

  it("puts texts that share words closer than texts that don't", () => {
    const question = testEmbedOne("can a new customer get a discount on a first order");
    const related = testEmbedOne("A salesperson may give a new customer up to 10% off a first order");
    const unrelated = testEmbedOne("Refunds are given as credit on the customer's account");
    expect(cosine(question, related)).toBeGreaterThan(cosine(question, unrelated));
  });

  it("never returns NaN, even for a text with no usable words", () => {
    const vector = testEmbedOne("?! ... the a an");
    expect(vector.every(Number.isFinite)).toBe(true);
    expect(cosine(vector, vector)).toBeCloseTo(1, 6);
  });
});

describe("splitPolicy: one passage per numbered rule, cited by line", () => {
  const document = [
    "# Returns policy",
    "",
    "1. Unopened items may be returned within 14 days.",
    "Some note that is not a rule.",
    "2) Opened items cannot be returned.",
    "",
    "   3. Faulty items are replaced.",
  ].join("\n");

  it("keeps each rule with its own line number and skips headings and notes", () => {
    expect(splitPolicy(document)).toEqual([
      { line: 3, content: "Unopened items may be returned within 14 days." },
      { line: 5, content: "Opened items cannot be returned." },
      { line: 7, content: "Faulty items are replaced." },
    ]);
  });

  it("reads Windows line endings the same way", () => {
    expect(splitPolicy(document.replaceAll("\n", "\r\n"))).toHaveLength(3);
  });

  it("refuses a rule that is too long to be one passage, naming its line", () => {
    expect(() => splitPolicy(`1. ${"x".repeat(1001)}`)).toThrow(/line 1 is longer than 1000/);
  });

  it("finds the title", () => {
    expect(policyTitle(document)).toBe("Returns policy");
    expect(policyTitle("1. a rule")).toBeNull();
  });
});

describe("embedViaRest (the owner's scripts), with a fake fetch", () => {
  const ok = (count: number) =>
    new Response(JSON.stringify({ success: true, result: { shape: [count, 1024], data: Array.from({ length: count }, () => vectorOf(1024)) } }));

  it("sends the token only in the Authorization header, and at most 100 texts per call", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return ok(JSON.parse(init.body as string).text.length);
    }) as unknown as typeof fetch;

    const vectors = await embedViaRest(
      Array.from({ length: 150 }, (_, i) => `text ${i}`),
      { accountId: "acct", apiToken: "secret-token", fetchImpl: fakeFetch },
    );
    expect(vectors).toHaveLength(150);
    expect(calls).toHaveLength(2); // 100 + 50
    expect(calls[0]!.url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/baai/bge-m3");
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer secret-token");
    expect(calls[0]!.init.body as string).not.toContain("secret-token");
  });

  it("fails with a message that never contains the token", async () => {
    const failing = (async () => new Response("denied secret-token", { status: 403 })) as unknown as typeof fetch;
    const error = await embedViaRest(["a"], { accountId: "acct", apiToken: "secret-token", fetchImpl: failing }).catch((e) => e);
    expect(error.message).toBe("Workers AI answered HTTP 403.");
  });

  it("needs both the account id and the token", async () => {
    await expect(embedViaRest(["a"], { accountId: "acct" })).rejects.toThrow(/WORKERS_AI_API_TOKEN/);
  });
});

describe("src/embed.ts in the test environment", () => {
  it("uses the offline test embedder (EMBEDDER=test) and returns one 1,024-number vector per text", async () => {
    const vectors = await embed(["first text", "second text"]);
    expect(vectors).toHaveLength(2);
    for (const vector of vectors) expect(vector).toHaveLength(1024);
    expect(vectors[0]).toEqual(testEmbedOne("first text"));
  });

  it("returns an empty list for no texts, without calling anything", async () => {
    expect(await embed([])).toEqual([]);
  });
});
