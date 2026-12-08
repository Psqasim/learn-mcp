-- 0008: row-level security (book lessons 19.8 and 19.9).
--
-- Until now only our own SQL kept companies apart (`WHERE org_id = $1`). One
-- forgotten filter would leak. From here the database also refuses: on every
-- table that holds company rows, a query sees, and may write, only the rows
-- of the company set for the current transaction.
--
--   ENABLE  turns the policies on for every role that doesn't bypass them.
--   FORCE   applies them to the table's owner too. (On Neon the owner role
--           also has BYPASSRLS, which skips policies even when forced, so
--           the owner's migration and seed scripts still see every row. The
--           Worker never connects as the owner: it uses stockroom_app.)
--
-- The policy, for all commands and all roles:
--   USING       which existing rows a query may see, update or delete;
--   WITH CHECK  which new or changed rows it may write.
-- current_setting('app.tenant_id', true) is NULL when no company is set (the
-- `true` means "missing is not an error"), and `org_id = NULL` is never true,
-- so a query with no company sees nothing: it fails closed.
--
-- The company is set by forTenant() in src/db.ts with
-- set_config('app.tenant_id', $1, true): `true` = for this transaction only,
-- so a pooled connection never carries one request's company into the next.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'sales.categories', 'sales.products', 'sales.customers', 'sales.orders', 'sales.order_items',
    'staging.flat_sales', 'staging.order_lines_1nf', 'staging.orders_2nf', 'staging.products_2nf',
    'staging.order_lines_2nf'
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

-- Row-level security doesn't apply to TRUNCATE: it empties a table for every
-- company at once. Nobody needs it, so no role may do it, not even the owner
-- (who could grant it back, but only on purpose, in a new migration).
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA sales, staging FROM PUBLIC, stockroom_app, CURRENT_USER;
