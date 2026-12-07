-- Step 14: a report run is also an MCP task, which can wait for the user's
-- confirmation and can be cancelled.
--
-- Only additions: earlier steps share this database and keep working, because
-- they neither name the new columns nor create rows in the new states.
ALTER TABLE sales.reports DROP CONSTRAINT reports_state_check;
ALTER TABLE sales.reports ADD CONSTRAINT reports_state_check CHECK (
  state IN ('running', 'awaiting_confirmation', 'awaiting_approval', 'published', 'refused', 'expired', 'failed',
            'cancelled')
);
ALTER TABLE sales.reports ADD COLUMN needs_confirmation boolean NOT NULL DEFAULT false;
ALTER TABLE sales.reports ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
