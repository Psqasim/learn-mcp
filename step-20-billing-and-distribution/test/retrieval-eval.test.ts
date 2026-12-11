// The evaluator's own logic, with a tiny hand-made world and no files, no
// database and no network. (The real question set is run by
// scripts/eval-retrieval.mjs, with the real model and, in CI, the test embedder.)
import { describe, expect, it } from "vitest";
import { testEmbed } from "../lib/embedding.mjs";
import {
  cosine,
  rankQuestions,
  rankingQuality,
  recommendThreshold,
  scoreAt,
  thresholdGrid,
  type EvalQuestion,
} from "../lib/retrieval-eval.mjs";

const policySets = {
  one: [
    { documentId: "returns", passages: [{ line: 3, content: "Unopened items may be returned within 14 days" }, { line: 4, content: "Refunds are paid as account credit" }] },
    { documentId: "discounts", passages: [{ line: 3, content: "A salesperson may give a new customer 10% off a first order" }] },
  ],
  two: [{ documentId: "returns", passages: [{ line: 3, content: "Unopened items may be returned within 30 days" }] }],
};
const embedTexts = async (texts: string[]) => testEmbed(texts);
const questions: EvalQuestion[] = [
  { id: "q1", policySet: "one", group: "meaning", question: "Can unopened items be returned within 14 days", expect: { document: "returns", line: 3 } },
  { id: "q2", policySet: "one", group: "meaning", question: "Does a new customer get 10% off a first order", expect: { document: "returns", line: 4 } }, // wrong on purpose
  { id: "q3", policySet: "one", group: "meaning", question: "weather forecast tomorrow", expect: null },
];

describe("retrieval evaluator", () => {
  it("cosine is 1 for the same direction and 0 for none in common", () => {
    expect(cosine([1, 0], [2, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
  });

  it("ranks only the company's own policy set", async () => {
    const rows = await rankQuestions({ questions: [{ ...questions[0]!, policySet: "two" }], policySets, embedTexts });
    // set "two" has one passage: it is the only candidate, never set one's.
    expect(rows[0]!.top).toHaveLength(1);
  });

  it("marks a right answer, a wrong answer and a question not covered", async () => {
    const rows = await rankQuestions({ questions, policySets, embedTexts });
    expect(rows[0]).toMatchObject({ top1: true, hit3: true });
    expect(rows[1]).toMatchObject({ top1: false });
    expect(rows[2]).toMatchObject({ top1: false, hit3: false });
    expect(rankingQuality(rows)).toEqual({ answerable: 2, top1: 1, hit3: 2 });
  });

  it("an answer only counts at or above the threshold, and a not-covered question only below it", async () => {
    const rows = await rankQuestions({ questions, policySets, embedTexts });
    // -1 is below every possible cosine, so nothing abstains; 0.99 is above
    // almost every score, so nearly everything does. (The weather question
    // shares no word with any rule and scores exactly 0, so a threshold of
    // 0.01 would already make it abstain.)
    const low = scoreAt(rows, -1);
    const high = scoreAt(rows, 0.99);
    expect(low).toMatchObject({ answeredRight: 1, abstainedRight: 0 }); // the weather question is still "answered"
    expect(high).toMatchObject({ answeredRight: 0, abstainedRight: 1 }); // everything abstains
  });

  it("recommends the middle of the thresholds that tie for the best accuracy", () => {
    const scores = [0.1, 0.2, 0.3, 0.4, 0.5].map((threshold, i) => ({
      threshold, answeredRight: 0, answerable: 0, abstainedRight: 0, notCovered: 0, accuracy: [0.5, 0.9, 0.9, 0.9, 0.5][i]!,
    }));
    expect(recommendThreshold(scores)).toBe(0.3);
  });

  it("builds a threshold grid with clean numbers", () => {
    expect(thresholdGrid(0.1, 0.3, 0.1)).toEqual([0.1, 0.2, 0.3]);
  });

  it("fails loudly for a question whose policy set doesn't exist", async () => {
    await expect(rankQuestions({ questions: [{ ...questions[0]!, policySet: "missing" }], policySets, embedTexts })).rejects.toThrow(/no passages/);
  });
});
