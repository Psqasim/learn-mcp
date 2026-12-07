// Types for retrieval-eval.mjs, so the TypeScript tests can import it.
export interface EvalQuestion {
  id: string;
  policySet: string;
  group: string;
  question: string;
  expect: { document: string; line: number } | null;
}
export interface EvalRow {
  id: string;
  group: string;
  expect: { document: string; line: number } | null;
  top: { document: string; line: number; score: number }[];
  best: number;
  top1: boolean;
  hit3: boolean;
}
export interface ThresholdScore {
  threshold: number;
  answeredRight: number;
  answerable: number;
  abstainedRight: number;
  notCovered: number;
  accuracy: number;
}

export function cosine(a: number[], b: number[]): number;
export function rankQuestions(options: {
  questions: EvalQuestion[];
  policySets: Record<string, { documentId: string; passages: { line: number; content: string }[] }[]>;
  embedTexts: (texts: string[]) => Promise<number[][]>;
}): Promise<EvalRow[]>;
export function scoreAt(rows: EvalRow[], threshold: number): ThresholdScore;
export function rankingQuality(rows: EvalRow[]): { answerable: number; top1: number; hit3: number };
export function thresholdGrid(from?: number, to?: number, step?: number): number[];
export function recommendThreshold(scores: ThresholdScore[]): number;
