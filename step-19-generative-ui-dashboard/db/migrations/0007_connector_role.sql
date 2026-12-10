-- 0007: the connector role, the database user the Worker connects as.
--
-- Two roles from now on (least privilege):
--   * the owner (neondb_owner) runs migrations and seed scripts. It owns the
--     tables and, on Neon, has BYPASSRLS, so the Worker must never use it.
--   * stockroom_app, the connector, is what the Worker (through Hyperdrive)
--     connects as. It can read the business tables and add orders, and
--     nothing else: no schema changes, no UPDATE, DELETE or TRUNCATE, and no
--     BYPASSRLS, so row-level security (migration 0008) always applies to it.
--
-- Why in SQL and not in the Neon console: a role made in the console or the
-- API joins neon_superuser and gets BYPASSRLS, which skips every policy. A
-- role made with CREATE ROLE gets neither.
--
-- No password here: a password is a secret, and this file is in git. The
-- owner sets it by hand on each branch (ALTER ROLE stockroom_app PASSWORD ...).
--
-- Roles live outside our schemas, so the test reset doesn't drop this one and
-- this migration runs again on every test run: hence IF NOT EXISTS.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

-- Set the attributes again, even if the role already existed, so no earlier
-- change by hand can leave it with more power than this file says.
-- SUPERUSER and REPLICATION aren't listed: Postgres lets only a role that
-- holds them change them, the Neon owner holds neither, so it can't have
-- granted them either (a new role starts without both). The connector-role
-- test checks rolsuper is false.
ALTER ROLE stockroom_app LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE;

-- It may look inside the two schemas, but not create anything in them.
GRANT USAGE ON SCHEMA sales, staging TO stockroom_app;

-- Read: every table a tool reads.
GRANT SELECT ON
  sales.categories, sales.products, sales.customers, sales.orders, sales.order_items,
  staging.flat_sales
TO stockroom_app;

-- Write: only what create_order needs. New orders, never changed or deleted.
GRANT INSERT ON sales.orders, sales.order_items TO stockroom_app;

-- copy_demo_to is for the owner's seed scripts only. Functions are executable
-- by everyone (PUBLIC) by default, so take that away.
REVOKE EXECUTE ON FUNCTION sales.copy_demo_to(text) FROM PUBLIC;
