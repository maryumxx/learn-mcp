SET LOCAL ROLE stockroom_migrator;

CREATE TABLE sales.company_settings (
  org_id text PRIMARY KEY,
  currency text NOT NULL CHECK (currency IN ('PKR', 'USD', 'EUR', 'GBP')),
  fiscal_year_start_month integer NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold integer NOT NULL CHECK (sales_threshold BETWEEN 0 AND 1000000000)
);

ALTER TABLE sales.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON sales.company_settings TO stockroom_connector, stockroom_migrator
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT, UPDATE ON sales.company_settings TO stockroom_connector;
REVOKE ALL ON sales.company_settings FROM PUBLIC;
REVOKE TRUNCATE ON sales.company_settings FROM stockroom_connector, stockroom_migrator;
