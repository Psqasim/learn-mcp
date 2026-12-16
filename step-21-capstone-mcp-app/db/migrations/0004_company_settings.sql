-- One row of settings per company (defaults apply until a manager changes them).
CREATE TABLE inventory.company_settings (
  org_id             text PRIMARY KEY CHECK (org_id <> ''),
  currency           char(3) NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
  -- A purchase order at or above this total asks the approver to type the
  -- amount, not just "yes". 0 means every order is asked the same way.
  approval_threshold numeric(12, 2) NOT NULL DEFAULT 0 CHECK (approval_threshold >= 0),
  -- A product counts as low when its stock is at or below its reorder point
  -- times this percentage (100 = at the reorder point).
  low_stock_percent  integer NOT NULL DEFAULT 100 CHECK (low_stock_percent BETWEEN 10 AND 300),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         text NOT NULL
);
ALTER TABLE inventory.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY company_settings_tenant ON inventory.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON inventory.company_settings TO stockroom_app;
