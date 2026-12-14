SET LOCAL ROLE stockroom_migrator;

-- A null upper bound preserves the one-year meaning of existing reports.
ALTER TABLE sales.reports ADD COLUMN through_year integer;
ALTER TABLE sales.reports ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE sales.reports ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE sales.reports ADD CONSTRAINT reports_range_check CHECK (through_year IS NULL OR through_year BETWEEN report_year AND LEAST(report_year + 2, 2100));
ALTER TABLE sales.reports DROP CONSTRAINT reports_org_id_user_id_report_year_reference_key;
ALTER TABLE sales.reports ADD UNIQUE NULLS NOT DISTINCT (org_id, user_id, report_year, reference, through_year);
ALTER TABLE sales.reports DROP CONSTRAINT reports_state_check;
ALTER TABLE sales.reports ADD CONSTRAINT reports_state_check
  CHECK (state IN ('queued', 'size_confirmation', 'reading', 'waiting', 'published', 'refused', 'expired', 'failed', 'cancelled'));
GRANT UPDATE (updated_at) ON sales.reports TO stockroom_connector;
