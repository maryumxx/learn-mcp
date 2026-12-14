SET LOCAL ROLE stockroom_migrator;

CREATE TABLE sales.reports (
  org_id text NOT NULL,
  run_id uuid NOT NULL,
  user_id text NOT NULL,
  report_year integer NOT NULL CHECK (report_year BETWEEN 2000 AND 2100),
  reference text NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'reading', 'waiting', 'published', 'refused', 'expired', 'failed')),
  summary jsonb CHECK (jsonb_typeof(summary) = 'object'),
  approver_id text,
  reason text,
  PRIMARY KEY (org_id, run_id),
  UNIQUE (org_id, user_id, report_year, reference)
);

ALTER TABLE sales.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.reports FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON sales.reports TO stockroom_connector, stockroom_migrator
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

REVOKE ALL ON sales.reports FROM PUBLIC;
GRANT SELECT, INSERT ON sales.reports TO stockroom_connector;
GRANT UPDATE (state, summary, approver_id, reason) ON sales.reports TO stockroom_connector;
