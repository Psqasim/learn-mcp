export interface ExpectedCall { tools: string[]; args: Record<string, unknown> }
export interface Graded { pass: boolean; chose: string; reason: string }
export function gradeCall(expected: ExpectedCall, calls: { name: string; input?: Record<string, unknown> }[]): Graded;
export function resultsTable(title: string, rows: { id: number; prompt: string; pass: boolean; chose: string; reason: string }[]): string;
