-- Step 07: one row of settings per company.
--
-- Like every business table: an org_id, row-level security enabled AND
-- forced, and one policy that checks reads (USING) and writes (WITH CHECK)
-- against the company set for the transaction. A company with no row yet
-- gets the defaults (src/settings.ts).
CREATE TABLE sales.company_settings (
  org_id            text PRIMARY KEY CHECK (org_id <> ''),
  -- ISO 4217 code, for example PKR or USD. The sales data itself has no
  -- currency column; this says which currency its amounts are in.
  currency          char(3) NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
  -- The month (1 to 12) the company's financial year starts in.
  fiscal_year_start smallint NOT NULL DEFAULT 7 CHECK (fiscal_year_start BETWEEN 1 AND 12),
  -- The order total at or above which the company counts an order as large.
  sales_threshold   numeric(12, 2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- The user id (from the verified token) of the admin who last changed it.
  updated_by        text NOT NULL
);

ALTER TABLE sales.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY company_settings_tenant ON sales.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector may read, add and change its company's row (an upsert needs
-- all three), but never delete one: the business tables stay append-only for
-- it, apart from this one row of settings.
GRANT SELECT, INSERT, UPDATE ON sales.company_settings TO stockroom_app;
