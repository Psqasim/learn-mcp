-- Step 16: the audit log. One row per tool call: who, which tool, when and how
-- it ended. No arguments and no results, so it holds no personal data beyond
-- the user's id.
CREATE TABLE sales.audit_log (
  org_id     text NOT NULL CHECK (org_id <> ''),
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  at         timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id    text NOT NULL,
  tool       text NOT NULL,
  outcome    text NOT NULL CHECK (outcome IN ('ok', 'refused', 'asked', 'error')),
  request_id text NOT NULL,
  PRIMARY KEY (org_id, id)
);

CREATE INDEX audit_log_by_time ON sales.audit_log (org_id, at DESC);

ALTER TABLE sales.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_log_tenant ON sales.audit_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Append-only for the server: it can add and read, never change or remove.
GRANT SELECT, INSERT ON sales.audit_log TO stockroom_app;
