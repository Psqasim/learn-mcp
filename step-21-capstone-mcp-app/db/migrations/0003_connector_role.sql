-- The connector role: the database user the Worker connects as (through
-- Hyperdrive). It has no BYPASSRLS, so the policies always apply to it, and it
-- can only do what the tools need. The owner runs migrations and seeds.
-- No password here (this file is in git): the owner sets it by hand with
-- ALTER ROLE stockroom_app PASSWORD '...'.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;
ALTER ROLE stockroom_app LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;

GRANT USAGE ON SCHEMA inventory TO stockroom_app;
GRANT SELECT ON ALL TABLES IN SCHEMA inventory TO stockroom_app;

-- Write: the catalog (products), the movements (add only), and purchase orders
-- (add, and change their status). Nothing is ever deleted.
GRANT INSERT, UPDATE ON inventory.products, inventory.suppliers TO stockroom_app;
GRANT INSERT ON inventory.categories, inventory.stock_movements, inventory.purchase_order_lines TO stockroom_app;
GRANT INSERT, UPDATE ON inventory.purchase_orders TO stockroom_app;
