-- Step 12: bulk order imports that run from a queue.
--
-- imports: one row per file. import_rows: one row per CSV row that has been
-- dealt with. Its primary key (company, import, row number) is what makes a
-- redelivered queue message harmless: a row can be claimed only once.
--
-- Progress is counted from import_rows, so there is no counter that a retry
-- could add to twice. Both tables are business tables: org_id, row-level
-- security enabled AND forced, one policy for reads and writes.
CREATE TABLE sales.imports (
  org_id         text NOT NULL CHECK (org_id <> ''),
  import_id      uuid NOT NULL,
  created_by     text NOT NULL,
  total_rows     int  NOT NULL CHECK (total_rows BETWEEN 1 AND 1000),
  stopped_reason text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE sales.import_rows (
  org_id     text NOT NULL CHECK (org_id <> ''),
  import_id  uuid NOT NULL,
  row_number int  NOT NULL,
  status     text NOT NULL CHECK (status IN ('done', 'failed')),
  reason     text,
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES sales.imports (org_id, import_id)
);

ALTER TABLE sales.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.imports FORCE ROW LEVEL SECURITY;
CREATE POLICY imports_tenant ON sales.imports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY import_rows_tenant ON sales.import_rows
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- UPDATE only to stop an import; the connector may never delete.
GRANT SELECT, INSERT, UPDATE ON sales.imports TO stockroom_app;
GRANT SELECT, INSERT ON sales.import_rows TO stockroom_app;
