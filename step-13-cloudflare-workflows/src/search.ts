import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { toVectorLiteral } from "../lib/embedding.mjs";

// Search by meaning: nearest-vector queries on pgvector.
//
// pgvector's <=> is cosine DISTANCE (0 = same direction, 2 = opposite). People
// think in similarity, so every query returns 1 - distance: 1 is identical,
// and a score near 0 is unrelated.
//
// Every query names the company (org_id = $1) AND runs inside forTenant, so
// row-level security filters the rows a second time. The question's vector is
// computed BEFORE the database is opened (src/embed.ts), so no connection is
// held while we wait for the model.

// How similar a passage must be to count as an answer. Below it the tool
// abstains ("I found nothing in your policies") instead of citing a rule that
// only looks related. Chosen from the retrieval question set (evals/retrieval.json)
// run with the real model (npm run eval:retrieval): questions the policies don't
// cover scored at most 0.42, and the right rule for answerable questions scored at
// least 0.70, so 0.60 sits in the gap with room on both sides. Only two
// questions are "not covered", so this is a measured starting point, not a proven
// one: re-run the eval after changing documents, and add questions as real ones appear.
// POLICY_MIN_SIMILARITY lets the test run use the number that suits the offline
// test embedder, whose scores are on a different scale. The deployed Worker
// sets nothing, so it always uses the default.
export const DEFAULT_MIN_SIMILARITY = 0.6;

export function minSimilarity(): number {
  const override = Number(env.POLICY_MIN_SIMILARITY);
  return env.POLICY_MIN_SIMILARITY && Number.isFinite(override) ? override : DEFAULT_MIN_SIMILARITY;
}

export interface PolicyHit {
  document: string;
  title: string;
  line: number;
  text: string;
  similarity: number;
}

export interface ProductHit {
  name: string;
  description: string;
  listPrice: string;
  similarity: number;
}

// Three decimals are plenty for a similarity score, and keep results short.
const round = (n: number) => Math.round(n * 1000) / 1000;

// The two search queries, exported so the query check (test/query-check.test.ts)
// can run the very same SQL as the owner role and prove each one filters on
// its own org_id, without row-level security's help.
export const POLICY_SEARCH_SQL = `SELECT p.document_id, d.title, p.line, p.content,
            1 - (p.embedding <=> $2::vector) AS similarity
       FROM sales.policy_passages AS p
       JOIN sales.policy_documents AS d
         ON d.org_id = p.org_id AND d.document_id = p.document_id
      WHERE p.org_id = $1
      ORDER BY p.embedding <=> $2::vector
      LIMIT $3`;

export const PRODUCT_SEARCH_SQL = `SELECT name, description, list_price,
            1 - (description_embedding <=> $2::vector) AS similarity
       FROM sales.products
      WHERE org_id = $1 AND description_embedding IS NOT NULL
      ORDER BY description_embedding <=> $2::vector
      LIMIT $3`;

// The nearest passages in the company's own policy documents, best first,
// already filtered by the threshold. The threshold is compared with the exact
// score; only the number shown to the caller is rounded, so a score of 0.5996
// can't pass a 0.6 threshold by being rounded up first.
export async function searchPolicy(
  db: Client,
  orgId: string,
  questionVector: number[],
  limit: number,
  threshold: number,
): Promise<{ hits: PolicyHit[]; bestSimilarity: number | null }> {
  const { rows } = await db.query<{
    document_id: string;
    title: string;
    line: number;
    content: string;
    similarity: number;
  }>(POLICY_SEARCH_SQL, [orgId, toVectorLiteral(questionVector), limit]);
  const scored = rows.map((r) => ({
    exact: Number(r.similarity),
    hit: {
      document: r.document_id,
      title: r.title,
      line: r.line,
      text: r.content,
      similarity: round(Number(r.similarity)),
    },
  }));
  return {
    hits: scored.filter((s) => s.exact >= threshold).map((s) => s.hit),
    bestSimilarity: scored[0]?.hit.similarity ?? null,
  };
}

// The company's products whose description is nearest the user's words.
// Products without an embedding yet are skipped, not guessed at.
export async function searchProducts(
  db: Client,
  orgId: string,
  questionVector: number[],
  limit: number,
  threshold: number,
): Promise<ProductHit[]> {
  const { rows } = await db.query<{
    name: string;
    description: string;
    list_price: string;
    similarity: number;
  }>(PRODUCT_SEARCH_SQL, [orgId, toVectorLiteral(questionVector), limit]);
  return rows
    .filter((r) => Number(r.similarity) >= threshold)
    .map((r) => ({
      name: r.name,
      description: r.description,
      listPrice: String(r.list_price),
      similarity: round(Number(r.similarity)),
    }));
}
