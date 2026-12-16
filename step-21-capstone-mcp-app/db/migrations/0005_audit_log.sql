-- One row per tool call: who, which tool, when, how it ended. No arguments and
-- no results. A changing tool is logged as 'started' before it runs.
CREATE TABLE inventory.audit_log (
  org_id     text NOT NULL CHECK (org_id <> ''),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id    text NOT NULL,
  tool       text NOT NULL,
  outcome    text NOT NULL CHECK (outcome IN ('started', 'ok', 'refused', 'asked', 'error')),
  request_id text NOT NULL,
  PRIMARY KEY (org_id, id)
);
CREATE INDEX audit_log_by_time ON inventory.audit_log (org_id, at DESC);
ALTER TABLE inventory.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_log_tenant ON inventory.audit_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
-- Append-only for the server: it can add and read, never change or remove.
GRANT SELECT, INSERT ON inventory.audit_log TO stockroom_app;
