import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

// Per-company settings: the source of truth is Neon (inventory.company_settings,
// under row-level security), and Workers KV keeps a short-lived copy under the
// company's own key, org:<orgId>:settings, so most reads skip the database. KV
// can be up to a minute stale in other locations after a change; for settings
// that change rarely, that is an acceptable price.

export const settingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  approvalThreshold: z
    .string()
    .describe("Purchase orders at or above this total need the approver to type the amount. An exact decimal string."),
  lowStockPercent: z
    .number()
    .int()
    .describe("A product is low when its stock is at or below its reorder point times this percentage."),
  updatedAt: z.string().nullable().describe("When a manager last changed them; null while they are the defaults."),
});
export type CompanySettings = z.infer<typeof settingsSchema>;

export interface SettingsChange {
  currency?: string;
  approvalThreshold?: number;
  lowStockPercent?: number;
}

// The same values as the column defaults in db/migrations/0004.
const DEFAULTS: CompanySettings = { currency: "PKR", approvalThreshold: "0.00", lowStockPercent: 100, updatedAt: null };

// How long a cached copy lives: KV's minimum, so a change made elsewhere is
// seen within about a minute.
const CACHE_SECONDS = 60;

export const SETTINGS_SQL = {
  read: `SELECT currency, approval_threshold::text AS approval_threshold, low_stock_percent, updated_at
           FROM inventory.company_settings WHERE org_id = $1`,
  // Insert the company's row, or change only the fields given (null keeps the
  // current value). WITH CHECK refuses a row for any other company.
  upsert: `INSERT INTO inventory.company_settings (org_id, currency, approval_threshold, low_stock_percent, updated_by)
           VALUES ($1, coalesce($2, 'PKR'), coalesce($3, 0), coalesce($4, 100), $5)
           ON CONFLICT (org_id) DO UPDATE SET
             currency           = coalesce($2, inventory.company_settings.currency),
             approval_threshold = coalesce($3, inventory.company_settings.approval_threshold),
             low_stock_percent  = coalesce($4, inventory.company_settings.low_stock_percent),
             updated_by         = $5,
             updated_at         = now()
           RETURNING currency, approval_threshold::text AS approval_threshold, low_stock_percent, updated_at`,
};

function fromRow(row: {
  currency: string;
  approval_threshold: string;
  low_stock_percent: number;
  updated_at: Date;
}): CompanySettings {
  return {
    currency: row.currency,
    approvalThreshold: row.approval_threshold,
    lowStockPercent: row.low_stock_percent,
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
      change.approvalThreshold ?? null,
      change.lowStockPercent ?? null,
      tenant.userId,
    ]);
    return fromRow(rows[0]);
  });
  // Drop the cached copy after the change is saved, so the next read in this
  // location goes to the database.
  await env.SETTINGS.delete(tenantKey(tenant, "settings"));
  return settings;
}
