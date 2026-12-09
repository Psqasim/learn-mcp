-- Step 13: sales reports built by a Workflow.
--
-- One row per run. The Workflow keeps its own state, but the row is what the
-- tools read: it is scoped to the company by row-level security, so a run id
-- from another company finds nothing, and it outlives the Workflow's own
-- retention. report_id is also the Workflow instance id.
CREATE TABLE sales.reports (
  org_id       text NOT NULL CHECK (org_id <> ''),
  report_id    uuid NOT NULL,
  created_by   text NOT NULL,
  period_from  date NOT NULL,
  period_to    date NOT NULL,
  state        text NOT NULL DEFAULT 'running'
               CHECK (state IN ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  current_step text NOT NULL DEFAULT 'queued',
  reason       text,
  data         jsonb,
  approved_by  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, report_id)
);

ALTER TABLE sales.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.reports FORCE ROW LEVEL SECURITY;
CREATE POLICY reports_tenant ON sales.reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- No DELETE: the connector may never remove a report.
GRANT SELECT, INSERT, UPDATE ON sales.reports TO stockroom_app;
