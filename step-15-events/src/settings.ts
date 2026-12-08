import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

// Per-company settings: the source of truth is Neon (sales.company_settings,
// under row-level security), and Workers KV keeps a short-lived copy under
// the company's own key, org:<orgId>:settings, so most reads skip the
// database. KV can be up to a minute stale in other locations after a change;
// for settings that change rarely, that is an acceptable price.

export const settingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  fiscalYearStart: z.number().int().min(1).max(12),
  salesThreshold: z.string().describe("An exact decimal string, in the company's currency."),
  monthlyTarget: z.string().describe("Monthly sales target, an exact decimal string; 0.00 means none."),
  updatedAt: z.string().nullable().describe("When an admin last changed them; null while they are the defaults."),
});
export type CompanySettings = z.infer<typeof settingsSchema>;

export interface SettingsChange {
  currency?: string;
  fiscalYearStart?: number;
  salesThreshold?: number;
  monthlyTarget?: number;
}

// The same values as the column defaults in db/migrations/0009.
const DEFAULTS: CompanySettings = { currency: "PKR", fiscalYearStart: 7, salesThreshold: "0.00", monthlyTarget: "0.00", updatedAt: null };

// How long a cached copy lives: KV's minimum, so a change made elsewhere is
// seen within about a minute.
const CACHE_SECONDS = 60;

export const SETTINGS_SQL = {
  read: `SELECT currency, fiscal_year_start, sales_threshold::text AS sales_threshold,
                monthly_target::text AS monthly_target, updated_at
           FROM sales.company_settings WHERE org_id = $1`,
  // Insert the company's row, or change only the fields given (null keeps
  // the current value). WITH CHECK refuses a row for any other company.
  upsert: `INSERT INTO sales.company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_by, monthly_target)
           VALUES ($1, coalesce($2, 'PKR'), coalesce($3, 7), coalesce($4, 0), $5, coalesce($6, 0))
           ON CONFLICT (org_id) DO UPDATE SET
             currency          = coalesce($2, sales.company_settings.currency),
             fiscal_year_start = coalesce($3, sales.company_settings.fiscal_year_start),
             sales_threshold   = coalesce($4, sales.company_settings.sales_threshold),
             monthly_target    = coalesce($6, sales.company_settings.monthly_target),
             updated_by        = $5,
             updated_at        = now()
           RETURNING currency, fiscal_year_start, sales_threshold::text AS sales_threshold,
             monthly_target::text AS monthly_target, updated_at`,
};

function fromRow(row: {
  currency: string;
  fiscal_year_start: number;
  sales_threshold: string;
  monthly_target: string;
  updated_at: Date;
}): CompanySettings {
  return {
    currency: row.currency,
    fiscalYearStart: row.fiscal_year_start,
    salesThreshold: row.sales_threshold,
    monthlyTarget: row.monthly_target,
    updatedAt: row.updated_at.toISOString(),
  };
}

async function readFromDatabase(db: Client, orgId: string): Promise<CompanySettings> {
  const { rows } = await db.query(SETTINGS_SQL.read, [orgId]);
  return rows[0] ? fromRow(rows[0]) : DEFAULTS;
}

export async function getSettings(
  tenant: TenantContext,
): Promise<{ settings: CompanySettings; source: "cache" | "database" }> {
  const key = tenantKey(tenant, "settings");
  // A cached copy is checked against the schema before it is trusted: a
  // malformed value is treated as a miss, never passed to the model.
  const cached = settingsSchema.safeParse(await env.SETTINGS.get(key, "json"));
  if (cached.success) return { settings: cached.data, source: "cache" };

  const settings = await forTenant(tenant, (db) => readFromDatabase(db, tenant.orgId));
  await env.SETTINGS.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  return { settings, source: "database" };
}

export async function updateSettings(tenant: TenantContext, change: SettingsChange): Promise<CompanySettings> {
  const settings = await forTenant(tenant, async (db) => {
    const { rows } = await db.query(SETTINGS_SQL.upsert, [
      tenant.orgId,
      change.currency ?? null,
      change.fiscalYearStart ?? null,
      change.salesThreshold ?? null,
      tenant.userId,
      change.monthlyTarget ?? null,
    ]);
    return fromRow(rows[0]);
  });
  // Drop the cached copy after the change is saved, so the next read in this
  // location goes to the database. (Other locations may serve the old copy
  // until it expires, at most CACHE_SECONDS.)
  await env.SETTINGS.delete(tenantKey(tenant, "settings"));
  return settings;
}
