-- Step 07: which tier each company is on.
--
-- A company with no row here is on the shared tier (the pooled Neon database,
-- kept apart by row-level security). A row with tier 'enterprise' sends the
-- company to its own dedicated database. Only an operator adds or changes a
-- row (see TENANCY.md, "Make enterprise"): no tool writes this table.
CREATE TABLE tenant (
  org_id     TEXT PRIMARY KEY REFERENCES organization (id) ON DELETE CASCADE,
  tier       TEXT NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
