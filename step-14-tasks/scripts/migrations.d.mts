// Types for migrations.mjs, so the TypeScript test setup can import it.
export function applyMigrations(
  connectionString: string,
  options?: { reset?: boolean; log?: (message: string) => void },
): Promise<string[]>;
