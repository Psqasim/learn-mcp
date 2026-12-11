// Two things the policy tools promise that the other tests can't see:
// 1. the threshold is compared with the exact score, not the rounded one;
// 2. the 50-documents-per-company limit holds when two admins add at once.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { MAX_DOCUMENTS_PER_COMPANY, PolicyRejected, replacePolicyDocument } from "../src/policies";
import { searchPolicy, searchProducts } from "../src/search";

describe("the threshold is compared with the exact score", () => {
  // A stand-in for the database that returns one row with a chosen score.
  const fakeDb = (similarity: number) =>
    ({
      query: async () => ({
        rows: [
          {
            document_id: "d",
            title: "T",
            line: 1,
            content: "rule",
            similarity,
            name: "p",
            description: "x",
            list_price: "1",
          },
        ],
      }),
    }) as unknown as Parameters<typeof searchPolicy>[0];

  it("0.5996 does not pass a 0.6 threshold by being rounded up to 0.6", async () => {
    const result = await searchPolicy(fakeDb(0.5996), "org-a", [0], 3, 0.6);
    expect(result.hits).toEqual([]);
    expect(result.bestSimilarity).toBe(0.6); // shown rounded, but not accepted
  });

  it("0.6004 and exactly 0.6 pass", async () => {
    expect((await searchPolicy(fakeDb(0.6004), "org-a", [0], 3, 0.6)).hits).toHaveLength(1);
    expect((await searchPolicy(fakeDb(0.6), "org-a", [0], 3, 0.6)).hits).toHaveLength(1);
  });

  it("the same holds for products", async () => {
    expect(await searchProducts(fakeDb(0.5996), "org-a", [0], 3, 0.6)).toEqual([]);
    expect(await searchProducts(fakeDb(0.6004), "org-a", [0], 3, 0.6)).toHaveLength(1);
  });
});

describe("the document limit holds when two admins add at the same time", () => {
  const ORG = "org-limit";
  const TENANT = { orgId: ORG, tier: "shared" } as const;

  // The owner role sets up and cleans up: the connector has no reason to
  // delete documents, and 49 separate connections to Neon would be far too slow.
  async function asOwner(statements: [string, unknown[]][]) {
    const client = new Client({ connectionString: (env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL });
    client.on("error", () => {});
    await client.connect();
    try {
      for (const [sql, params] of statements) await client.query(sql, params);
    } finally {
      await client.end().catch(() => {});
    }
  }

  const cleanUp = () =>
    asOwner([
      ["DELETE FROM sales.policy_passages WHERE org_id = $1", [ORG]],
      ["DELETE FROM sales.policy_documents WHERE org_id = $1", [ORG]],
    ]);

  // One less than the limit, in a single statement.
  const fillToJustBelowTheLimit = () =>
    asOwner([
      [
        `INSERT INTO sales.policy_documents (org_id, document_id, title, updated_by)
         SELECT $1, 'doc-' || g, 'doc', 'user-limit' FROM generate_series(1, $2::int) AS g`,
        [ORG, MAX_DOCUMENTS_PER_COMPANY - 1],
      ],
    ]);

  const add = (documentId: string) =>
    forTenant(TENANT, (db) => replacePolicyDocument(db, ORG, "user-limit", { documentId, title: documentId, passages: [], vectors: [] }));

  beforeAll(cleanUp);
  afterAll(cleanUp);

  it("ends with exactly 50 documents, and one of the two is refused", async () => {
    await fillToJustBelowTheLimit();

    const results = await Promise.allSettled([add("last-a"), add("last-b")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(refused).toHaveLength(1);
    expect(refused[0]!.reason).toBeInstanceOf(PolicyRejected);

    const count = await forTenant(TENANT, async (db) => (await db.query("SELECT count(*)::int AS n FROM sales.policy_documents WHERE org_id = $1", [ORG])).rows[0].n);
    expect(count).toBe(MAX_DOCUMENTS_PER_COMPANY);
  });
});
