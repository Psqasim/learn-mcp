import { env } from "cloudflare:workers";
import { EMBEDDING_MODEL, MAX_BATCH, checkVectors, testEmbed } from "../lib/embedding.mjs";

// Turns texts into 1,024-number vectors with bge-m3 on Workers AI, through the
// Worker's AI binding (no API token: the binding is the permission).
//
// Questions and passages must go through THIS one function (or the owner's
// script, which calls the same model): vectors from two models can't be
// compared, and a mix returns nonsense without any error.
//
// Tests and CI set EMBEDDER=test (see vitest.config.ts) to use the
// deterministic word-hashing embedder instead, so they need no network. The
// deployed Worker has no such variable, so it always uses the real model.
export async function embed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (env.EMBEDDER === "test") return checkVectors(testEmbed(texts), texts.length);

  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += MAX_BATCH) {
    const batch = texts.slice(start, start + MAX_BATCH);
    // The model's reply is checked, not trusted: one vector of exactly 1,024
    // numbers per text, or this throws.
    const output: unknown = await env.AI.run(EMBEDDING_MODEL, { text: batch });
    vectors.push(...checkVectors(output, batch.length));
  }
  return vectors;
}
