// Types for embedding.mjs, so the TypeScript Worker and tests can import it.
export const EMBEDDING_MODEL: "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS: 1024;
export const MAX_BATCH: 100;
export const MAX_PASSAGE_LENGTH: 1000;

export function checkVectors(output: unknown, expectedCount: number): number[][];

export function embedViaRest(
  texts: string[],
  options: { accountId?: string; apiToken?: string; fetchImpl?: typeof fetch },
): Promise<number[][]>;

export function testEmbedOne(text: string): number[];
export function testEmbed(texts: string[]): number[][];

export interface Passage {
  line: number;
  content: string;
}
export function splitPolicy(text: string): Passage[];
export function policyTitle(text: string): string | null;
export function toVectorLiteral(vector: number[]): string;
