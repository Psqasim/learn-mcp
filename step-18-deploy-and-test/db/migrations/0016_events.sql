-- Step 15: events.
--
-- event_outbox: one row per thing that happened. It is written in the SAME
-- transaction as the change that caused it (the transactional outbox), so a
-- rolled-back order leaves no event and a committed one can't lose its event.
-- A queue publishes the rows afterwards; published_at says that it did.
--
-- dedupe_key makes "once" a database rule: one order.created per order, and
-- one sales.threshold_reached per company, month and target.
CREATE TABLE sales.event_outbox (
  org_id       text NOT NULL CHECK (org_id <> ''),
  event_id     uuid NOT NULL DEFAULT gen_random_uuid(),
  name         text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  dedupe_key   text NOT NULL,
  data         jsonb NOT NULL,
  -- The time of the insert, not of the transaction's start: with the
  -- company's emit lock held, it grows in commit order, so a cursor over
  -- (created_at, event_id) never skips an event.
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  PRIMARY KEY (org_id, event_id),
  UNIQUE (org_id, dedupe_key)
);

CREATE INDEX event_outbox_by_time ON sales.event_outbox (org_id, created_at, event_id);

ALTER TABLE sales.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY event_outbox_tenant ON sales.event_outbox
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- UPDATE only to mark a row published; the connector may never delete.
GRANT SELECT, INSERT, UPDATE ON sales.event_outbox TO stockroom_app;

-- The monthly sales target whose crossing raises an event. 0 means no target.
ALTER TABLE sales.company_settings
  ADD COLUMN monthly_target numeric(12, 2) NOT NULL DEFAULT 0 CHECK (monthly_target >= 0);
