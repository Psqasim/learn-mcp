-- Row-level security on every table that holds company rows: a query sees, and
-- may write, only the rows of the company set for its transaction
-- (set_config('app.tenant_id', ..., true) in src/db.ts). With no company set
-- the setting is NULL, `org_id = NULL` is never true, and nothing is visible.
--   ENABLE turns the policies on; FORCE applies them to the table owner too.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'inventory.categories', 'inventory.suppliers', 'inventory.products', 'inventory.stock_movements',
    'inventory.purchase_orders', 'inventory.purchase_order_lines'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY company_rows ON %s FOR ALL TO PUBLIC
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      t);
  END LOOP;
END
$$;

-- Row-level security doesn't apply to TRUNCATE, so nobody may do it.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA inventory FROM PUBLIC, CURRENT_USER;
