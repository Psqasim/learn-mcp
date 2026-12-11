-- Step 16: a changing tool writes 'started' before it runs, so a change is
-- never left without a row even if writing the outcome fails afterwards.
ALTER TABLE sales.audit_log DROP CONSTRAINT audit_log_outcome_check;
ALTER TABLE sales.audit_log ADD CONSTRAINT audit_log_outcome_check
  CHECK (outcome IN ('started', 'ok', 'refused', 'asked', 'error'));
