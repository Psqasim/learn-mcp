// npm run embed:check
//
// One tiny call to the real model, to prove the token works and the answer has
// the shape the code expects, before anything is stored. It embeds three short
// texts and prints only: how many vectors came back, how many numbers each
// has, and the cosine similarity between pairs. No vector, token or account id
// is printed.
//
// Needs WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .dev.vars.step08.
import { EMBEDDING_DIMENSIONS, embedViaRest } from "../lib/embedding.mjs";

const texts = [
  "Can I give a new customer a discount on their first order?",
  "A salesperson may give a new customer up to 10% off a first order.",
  "Refunds are given as credit on the customer's account.",
];

const cosine = (a, b) => a.reduce((sum, n, i) => sum + n * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));

try {
  const vectors = await embedViaRest(texts, {
    accountId: process.env.WORKERS_AI_ACCOUNT_ID,
    apiToken: process.env.WORKERS_AI_API_TOKEN,
  });
  console.log(`vectors: ${vectors.length}, numbers each: ${vectors.map((v) => v.length).join(", ")} (expected ${EMBEDDING_DIMENSIONS})`);
  console.log(`question vs the rule that answers it:   ${cosine(vectors[0], vectors[1]).toFixed(3)}`);
  console.log(`question vs an unrelated rule:          ${cosine(vectors[0], vectors[2]).toFixed(3)}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
