// Search by meaning, on the real test databases (the shared one and the
// enterprise company's dedicated one), as the connector role, with row-level
// security forced. The vectors come from the offline test embedder, so these
// tests prove the plumbing: the right company's passages, citations, abstaining
// and isolation. How GOOD the real model's ranking is gets measured separately,
// with the real model (the retrieval question set).
import { describe, expect, it } from "vitest";
import type { TenantContext } from "../src/tenant";
import { EMPTY_COMPANY, MEMBER_OF_A, USER_A, USER_B, callTool, signedInAs } from "./mcp-client";

// The enterprise company lives in its own database (org-ent), and so does the
// decoy company beside it. Their tier is what sends the call there.
const ENTERPRISE: TenantContext = { orgId: "org-ent", userId: "user-e", role: "member", tier: "enterprise", requestId: "test-e" };
const DECOY: TenantContext = { orgId: "org-decoy", userId: "user-x", role: "admin", tier: "enterprise", requestId: "test-x" };

const DISCOUNT_QUESTION = "Can a salesperson give a new customer a discount on a first order?";
const ASK_FOR_B_ONLY_RULE = "Zeta Only-B Store secret anniversary rebate on a pallet of cooking oil";
const ASK_FOR_DECOY_RULE = "Decoy Traders secret loyalty rebate on a carton of shampoo";
const SHARED_DOCUMENTS = ["credit", "discounts", "returns"];

const search = (who: TenantContext, question: string) =>
  callTool(signedInAs(who), "search_sales_policy", { question });

describe("search_sales_policy", () => {
  it("returns the matching rule with the document and line to cite", async () => {
    const result = await search(USER_A, DISCOUNT_QUESTION);
    expect(result.isError).toBeFalsy();
    const { abstained, passages } = result.structuredContent;
    expect(abstained).toBe(false);
    expect(passages.length).toBeLessThanOrEqual(3);
    expect(passages[0]).toMatchObject({ document: "discounts", line: 3 });
    expect(passages[0].text).toContain("10%");
    // Best first.
    const scores = passages.map((p: { similarity: number }) => p.similarity);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(result.content[0].text).toContain("[discounts, line 3]");
  });

  it("gives every company its own rules: enterprise says 5%, shared says 10%", async () => {
    const shared = await search(USER_A, DISCOUNT_QUESTION);
    const enterprise = await search(ENTERPRISE, DISCOUNT_QUESTION);
    expect(shared.structuredContent.passages[0].text).toContain("10%");
    expect(enterprise.structuredContent.passages[0].text).toContain("5%");
    expect(enterprise.structuredContent.passages[0].text).not.toContain("10%");
  });

  it("works the same for a member as for an admin: every member may search", async () => {
    const result = await search(MEMBER_OF_A, DISCOUNT_QUESTION);
    expect(result.structuredContent.passages[0]).toMatchObject({ document: "discounts", line: 3 });
  });

  it("abstains when nothing matches, instead of citing a near miss", async () => {
    const result = await search(USER_A, "What is the weather forecast for Lahore tomorrow evening?");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.abstained).toBe(true);
    expect(result.structuredContent.passages).toEqual([]);
    expect(result.content[0].text).toMatch(/don't cover it/);
  });

  it("abstains for a company with no policy documents at all", async () => {
    const result = await search(EMPTY_COMPANY, DISCOUNT_QUESTION);
    expect(result.structuredContent.abstained).toBe(true);
    expect(result.structuredContent.bestSimilarity).toBeNull();
  });

  it("takes no company id: an extra argument is refused, not ignored", async () => {
    const result = await callTool(signedInAs(USER_A), "search_sales_policy", {
      question: DISCOUNT_QUESTION,
      org_id: "org-b",
    });
    expect(result.isError ?? Boolean(result.error)).toBeTruthy();
  });

  it("refuses a question that is too short or too long", async () => {
    for (const question of ["", "ab", "x".repeat(301)]) {
      const result = await callTool(signedInAs(USER_A), "search_sales_policy", { question });
      expect(result.isError ?? Boolean(result.error)).toBeTruthy();
    }
  });
});

describe("tenant isolation of policy search (real databases, row-level security on)", () => {
  it("company B can find its own special rule", async () => {
    const result = await search(USER_B, ASK_FOR_B_ONLY_RULE);
    expect(result.structuredContent.passages[0]).toMatchObject({ document: "zeta-terms", line: 1 });
  });

  it("company A, asking for exactly that rule, never gets it (same database)", async () => {
    const result = await search(USER_A, ASK_FOR_B_ONLY_RULE);
    const documents = result.structuredContent.passages.map((p: { document: string }) => p.document);
    expect(documents).not.toContain("zeta-terms");
    expect(JSON.stringify(result)).not.toMatch(/Zeta|40%/);
    // Whatever it does return belongs to company A's own documents.
    for (const document of documents) expect(SHARED_DOCUMENTS).toContain(document);
  });

  it("the enterprise company's database holds a decoy company, which can find its own rule", async () => {
    const result = await search(DECOY, ASK_FOR_DECOY_RULE);
    expect(result.structuredContent.passages[0]).toMatchObject({ document: "decoy-terms", line: 1 });
  });

  it("the enterprise company, in the SAME database as the decoy, never gets the decoy's rule", async () => {
    const result = await search(ENTERPRISE, ASK_FOR_DECOY_RULE);
    expect(JSON.stringify(result)).not.toMatch(/Decoy|35%/);
    for (const { document } of result.structuredContent.passages) expect(SHARED_DOCUMENTS).toContain(document);
  });

  it("a shared company never sees the enterprise or decoy rules (different database)", async () => {
    const result = await search(USER_A, ASK_FOR_DECOY_RULE);
    expect(JSON.stringify(result)).not.toMatch(/Decoy|35%|AED/);
  });

  it("never returns a vector, a company id or another company's data in the result", async () => {
    const result = await search(USER_A, DISCOUNT_QUESTION);
    const everything = JSON.stringify(result);
    expect(everything).not.toMatch(/org-a|org-b|org-ent|embedding/);
  });
});

describe("find_products", () => {
  const find = (who: TenantContext, description: string, extra: Record<string, unknown> = {}) =>
    callTool(signedInAs(who), "find_products", { description, ...extra });

  it("finds a product by what it is for, not by its name", async () => {
    const result = await find(USER_A, "washing powder for cleaning clothes and laundry");
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.products[0].name).toBe("Detergent 1kg");
    expect(typeof result.structuredContent.products[0].listPrice).toBe("string");
  });

  it("returns no products when none is close, instead of inventing one", async () => {
    const result = await find(USER_A, "a spaceship engine for travelling between stars");
    expect(result.structuredContent.products).toEqual([]);
    expect(result.content[0].text).toMatch(/No product/);
  });

  it("respects the limit", async () => {
    const result = await find(USER_A, "bottle of liquid for washing", { limit: 2 });
    expect(result.structuredContent.products.length).toBeLessThanOrEqual(2);
  });

  it("a company with no products gets none, though other companies have them", async () => {
    const result = await find(EMPTY_COMPANY, "washing powder for cleaning clothes and laundry");
    expect(result.structuredContent.products).toEqual([]);
  });

  it("works in the enterprise company's own database", async () => {
    const result = await find(ENTERPRISE, "washing powder for cleaning clothes and laundry");
    expect(result.structuredContent.products[0].name).toBe("Detergent 1kg");
  });

  it("refuses a company id as an argument", async () => {
    const result = await find(USER_A, "washing powder", { org_id: "org-b" });
    expect(result.isError ?? Boolean(result.error)).toBeTruthy();
  });
});
