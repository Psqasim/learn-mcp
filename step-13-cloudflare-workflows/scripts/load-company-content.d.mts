// Types for load-company-content.mjs, so the TypeScript test setup can import it.
import type { Client } from "pg";

export function loadCompanyContent(
  client: Client,
  options: { orgId: string; policySet: string; embedTexts: (texts: string[]) => Promise<number[][]> },
): Promise<{ documents: number; passages: number; products: number }>;
