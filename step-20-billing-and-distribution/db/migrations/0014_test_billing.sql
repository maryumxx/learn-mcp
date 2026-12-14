SET LOCAL ROLE stockroom_migrator;

-- Product-wide reference values. Company subscriptions and Checkout records use RLS below.
CREATE TABLE sales.plan_catalog (
  plan text PRIMARY KEY,
  monthly_units integer NOT NULL CHECK (monthly_units > 0),
  monthly_cents integer NOT NULL CHECK (monthly_cents >= 0)
);
INSERT INTO sales.plan_catalog VALUES ('free', 100, 0), ('team', 1000, 1900), ('scale', 5000, 4900);

CREATE TABLE sales.company_plans (
  org_id text PRIMARY KEY,
  plan text NOT NULL REFERENCES sales.plan_catalog(plan),
  subscription_id text,
  event_time bigint NOT NULL,
  cancellation boolean NOT NULL DEFAULT false
);
CREATE TABLE sales.checkout_sessions (
  org_id text NOT NULL,
  session_id text NOT NULL,
  user_id text NOT NULL,
  plan text NOT NULL REFERENCES sales.plan_catalog(plan),
  PRIMARY KEY (org_id, session_id)
);
CREATE TABLE sales.billing_events (
  org_id text NOT NULL,
  event_id text NOT NULL,
  PRIMARY KEY (org_id, event_id)
);

DO $policies$
DECLARE company_table regclass;
BEGIN
  FOREACH company_table IN ARRAY ARRAY['sales.company_plans', 'sales.checkout_sessions', 'sales.billing_events']::regclass[]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', company_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', company_table);
    EXECUTE format($sql$ CREATE POLICY company_isolation ON %s TO stockroom_connector, stockroom_migrator
      USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
      WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), '')) $sql$, company_table);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC', company_table);
  END LOOP;
END
$policies$;

REVOKE ALL ON sales.plan_catalog FROM PUBLIC;
GRANT SELECT ON sales.plan_catalog, sales.company_plans, sales.checkout_sessions, sales.billing_events TO stockroom_connector;
GRANT INSERT ON sales.company_plans, sales.checkout_sessions, sales.billing_events TO stockroom_connector;
GRANT UPDATE (plan, subscription_id, event_time, cancellation) ON sales.company_plans TO stockroom_connector;
