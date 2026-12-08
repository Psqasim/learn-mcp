-- Step 10: what one company's admin writes into its company-playbook skill.
--
-- Free text, kept as plain data and never as instructions (src/skills.ts quotes
-- it). Like every business table: an org_id, row-level security enabled AND
-- forced, and one policy for reads and writes.
CREATE TABLE sales.company_playbook (
  org_id         text PRIMARY KEY CHECK (org_id <> ''),
  sales_targets  text NOT NULL DEFAULT '' CHECK (char_length(sales_targets) <= 1000),
  product_terms  text NOT NULL DEFAULT '' CHECK (char_length(product_terms) <= 1000),
  sign_off_steps text NOT NULL DEFAULT '' CHECK (char_length(sign_off_steps) <= 1000),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     text NOT NULL
);

ALTER TABLE sales.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_playbook FORCE ROW LEVEL SECURITY;

CREATE POLICY company_playbook_tenant ON sales.company_playbook
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- An upsert needs all three; the connector may never delete.
GRANT SELECT, INSERT, UPDATE ON sales.company_playbook TO stockroom_app;
