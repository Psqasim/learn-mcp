-- Billing (the self-serve extra): plans, Checkout sessions and the Stripe events already handled.

-- The three plans. Reference data with no company in it, so it lives apart
-- from the business tables; the server may only read it.
CREATE SCHEMA billing;
CREATE TABLE billing.plans (
  code          text PRIMARY KEY CHECK (code IN ('free', 'pro', 'team')),
  name          text NOT NULL,
  price_usd     integer NOT NULL CHECK (price_usd >= 0),
  monthly_units integer NOT NULL CHECK (monthly_units > 0)
);
INSERT INTO billing.plans (code, name, price_usd, monthly_units) VALUES
  ('free', 'Free', 0, 50), ('pro', 'Pro', 29, 2000), ('team', 'Team', 99, 10000);

-- A company's plan. No row means Free. last_event_at is the time of the Stripe
-- event that set it, so an older event can't undo a newer one.
CREATE TABLE inventory.company_plan (
  org_id          text PRIMARY KEY CHECK (org_id <> ''),
  plan            text NOT NULL REFERENCES billing.plans (code),
  subscription_id text,
  last_event_at   bigint NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Which company each Checkout session was made for. Written by the server when
-- it creates the session: the webhook trusts this, never Stripe metadata.
CREATE TABLE inventory.checkout_sessions (
  org_id          text NOT NULL CHECK (org_id <> ''),
  session_id      text NOT NULL UNIQUE,
  plan            text NOT NULL CHECK (plan IN ('pro', 'team')),
  created_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  subscription_id text,
  -- Set when the subscription ends: a payment for it can't bring the plan back,
  -- even when Stripe's one-second event times tie.
  ended_at        timestamptz,
  PRIMARY KEY (org_id, session_id)
);
CREATE INDEX checkout_sessions_by_subscription ON inventory.checkout_sessions (subscription_id);

-- One row per Stripe event handled, so a redelivery changes nothing.
CREATE TABLE inventory.stripe_events (
  org_id      text NOT NULL CHECK (org_id <> ''),
  event_id    text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_id)
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['inventory.company_plan', 'inventory.checkout_sessions', 'inventory.stripe_events'] LOOP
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

REVOKE TRUNCATE ON inventory.company_plan, inventory.checkout_sessions, inventory.stripe_events FROM PUBLIC, CURRENT_USER;
GRANT SELECT, INSERT, UPDATE ON inventory.company_plan, inventory.checkout_sessions TO stockroom_app;
GRANT SELECT, INSERT ON inventory.stripe_events TO stockroom_app;

-- A webhook has no signed-in user, so no company is set and row-level security
-- hides every record. These two functions are the only way past it: each takes
-- one Stripe id and returns one company id, nothing else. They run as their
-- owner (SECURITY DEFINER), with a fixed search_path.
CREATE FUNCTION billing.company_for_session(p_session text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS 'SELECT org_id FROM inventory.checkout_sessions WHERE session_id = p_session';
CREATE FUNCTION billing.company_for_subscription(p_subscription text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
  AS 'SELECT org_id FROM inventory.checkout_sessions WHERE subscription_id = p_subscription LIMIT 1';
REVOKE ALL ON FUNCTION billing.company_for_session(text), billing.company_for_subscription(text) FROM PUBLIC;

GRANT USAGE ON SCHEMA billing TO stockroom_app;
GRANT SELECT ON billing.plans TO stockroom_app;
GRANT EXECUTE ON FUNCTION billing.company_for_session(text), billing.company_for_subscription(text) TO stockroom_app;
