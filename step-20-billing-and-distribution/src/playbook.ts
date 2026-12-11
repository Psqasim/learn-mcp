import { forTenant } from "./db";
import type { TenantContext } from "./tenant";

// A company's playbook text, in Neon under row-level security. No cache: the
// skill's digest must change as soon as the text does, so the client asks the
// person to approve the new content.

export const MAX_PLAYBOOK_FIELD = 1000;

export interface Playbook {
  salesTargets: string;
  productTerms: string;
  signOffSteps: string;
}

export const PLAYBOOK_SQL = {
  read: `SELECT sales_targets, product_terms, sign_off_steps
           FROM sales.company_playbook WHERE org_id = $1`,
  // Add the company's row, or change only the fields given (null keeps them).
  upsert: `INSERT INTO sales.company_playbook (org_id, sales_targets, product_terms, sign_off_steps, updated_by)
           VALUES ($1, coalesce($2, ''), coalesce($3, ''), coalesce($4, ''), $5)
           ON CONFLICT (org_id) DO UPDATE SET
             sales_targets  = coalesce($2, sales.company_playbook.sales_targets),
             product_terms  = coalesce($3, sales.company_playbook.product_terms),
             sign_off_steps = coalesce($4, sales.company_playbook.sign_off_steps),
             updated_by     = $5,
             updated_at     = now()
           RETURNING sales_targets, product_terms, sign_off_steps`,
};

interface Row {
  sales_targets: string;
  product_terms: string;
  sign_off_steps: string;
}

const fromRow = (row: Row | undefined): Playbook => ({
  salesTargets: row?.sales_targets ?? "",
  productTerms: row?.product_terms ?? "",
  signOffSteps: row?.sign_off_steps ?? "",
});

export function getPlaybook(tenant: TenantContext): Promise<Playbook> {
  return forTenant(tenant, async (db) => fromRow((await db.query<Row>(PLAYBOOK_SQL.read, [tenant.orgId])).rows[0]));
}

export function updatePlaybook(tenant: TenantContext, change: Partial<Playbook>): Promise<Playbook> {
  return forTenant(tenant, async (db) => {
    const { rows } = await db.query<Row>(PLAYBOOK_SQL.upsert, [
      tenant.orgId,
      change.salesTargets ?? null,
      change.productTerms ?? null,
      change.signOffSteps ?? null,
      tenant.userId,
    ]);
    return fromRow(rows[0]);
  });
}
