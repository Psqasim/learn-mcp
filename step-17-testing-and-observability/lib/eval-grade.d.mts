export interface Expected {
  tools: string[];
  args: Record<string, string | number | boolean>;
}
export interface Graded {
  pass: boolean;
  chose: string;
  reason: string;
}
export function gradeCall(expected: Expected, calls: { name: string; input?: Record<string, unknown> }[]): Graded;
export function resultsTable(title: string, rows: (Graded & { id: number; prompt: string })[]): string;
