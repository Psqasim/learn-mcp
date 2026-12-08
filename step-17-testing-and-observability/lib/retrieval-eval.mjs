// The retrieval evaluator: how good is search by meaning on OUR questions?
//
// It needs no database. It embeds the policy passages and the questions with
// whatever embedder it is given, ranks passages by cosine similarity (the same
// number pgvector's <=> gives, as 1 - distance) and scores the ranking against
// the answers written in evals/retrieval.json. Used by scripts/eval-retrieval.mjs
// (real model, or the offline test embedder in CI) and by the unit tests.
//
// A question is judged two ways, because search has two jobs:
// - answerable: the right rule must rank FIRST and score at or above the
//   threshold (top-1), or at least appear in the top 3 (hit@3);
// - not covered (expect: null): the best score must stay BELOW the threshold,
//   so search abstains instead of citing a rule that only looks related.

export function cosine(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

// policySets: { shared: [{ documentId, passages: [{ line, content }] }], ... }
// embedTexts: (texts) => Promise<number[][]>
export async function rankQuestions({ questions, policySets, embedTexts }) {
  const passages = [];
  for (const [policySet, documents] of Object.entries(policySets)) {
    for (const doc of documents) {
      for (const p of doc.passages) passages.push({ policySet, document: doc.documentId, line: p.line, text: p.content });
    }
  }
  const vectors = await embedTexts([...passages.map((p) => p.text), ...questions.map((q) => q.question)]);
  const passageVectors = vectors.slice(0, passages.length);
  const questionVectors = vectors.slice(passages.length);

  return questions.map((q, index) => {
    const ranked = passages
      .map((p, i) => ({ document: p.document, line: p.line, text: p.text, policySet: p.policySet, score: cosine(questionVectors[index], passageVectors[i]) }))
      .filter((p) => p.policySet === q.policySet)
      .sort((a, b) => b.score - a.score);
    if (ranked.length === 0) throw new Error(`Question ${q.id} names a policy set with no passages: ${q.policySet}`);
    const matches = (p) => q.expect !== null && p.document === q.expect.document && p.line === q.expect.line;
    return {
      id: q.id,
      group: q.group,
      expect: q.expect,
      top: ranked.slice(0, 3).map((p) => ({ document: p.document, line: p.line, score: p.score })),
      best: ranked[0].score,
      top1: matches(ranked[0]),
      hit3: ranked.slice(0, 3).some(matches),
    };
  });
}

// The score at one threshold. `rows` come from rankQuestions.
export function scoreAt(rows, threshold) {
  const answerable = rows.filter((r) => r.expect !== null);
  const notCovered = rows.filter((r) => r.expect === null);
  const answeredRight = answerable.filter((r) => r.top1 && r.best >= threshold).length;
  const abstainedRight = notCovered.filter((r) => r.best < threshold).length;
  return {
    threshold,
    answeredRight,
    answerable: answerable.length,
    abstainedRight,
    notCovered: notCovered.length,
    accuracy: rows.length === 0 ? 0 : (answeredRight + abstainedRight) / rows.length,
  };
}

// Ranking quality that doesn't depend on the threshold.
export function rankingQuality(rows) {
  const answerable = rows.filter((r) => r.expect !== null);
  return {
    answerable: answerable.length,
    top1: answerable.filter((r) => r.top1).length,
    hit3: answerable.filter((r) => r.hit3).length,
  };
}

export function thresholdGrid(from = 0.05, to = 0.95, step = 0.05) {
  const grid = [];
  for (let t = from; t <= to + 1e-9; t += step) grid.push(Math.round(t * 1000) / 1000);
  return grid;
}

// The middle of the thresholds that tie for the best accuracy. The middle,
// not an edge, so a small change in scores doesn't tip a question over.
export function recommendThreshold(scores) {
  const best = Math.max(...scores.map((s) => s.accuracy));
  const winners = scores.filter((s) => Math.abs(s.accuracy - best) < 1e-9);
  return winners[Math.floor(winners.length / 2)].threshold;
}
