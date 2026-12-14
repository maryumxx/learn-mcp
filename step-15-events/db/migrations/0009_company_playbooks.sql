SET LOCAL ROLE stockroom_migrator;

CREATE TABLE sales.company_playbooks (
  org_id text PRIMARY KEY,
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object')
);

ALTER TABLE sales.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_playbooks FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON sales.company_playbooks TO stockroom_connector, stockroom_migrator
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT, UPDATE ON sales.company_playbooks TO stockroom_connector;
REVOKE ALL ON sales.company_playbooks FROM PUBLIC;
REVOKE TRUNCATE ON sales.company_playbooks FROM stockroom_connector, stockroom_migrator;
