SET LOCAL ROLE stockroom_migrator;

CREATE TABLE sales.imports (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  user_id text NOT NULL,
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  total integer NOT NULL CHECK (total BETWEEN 1 AND 500),
  refusal_reason text,
  PRIMARY KEY (org_id, import_id),
  UNIQUE (org_id, user_id, fingerprint)
);

CREATE TABLE sales.import_rows (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number BETWEEN 2 AND 501),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'string'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  order_id text,
  reason text,
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES sales.imports (org_id, import_id),
  FOREIGN KEY (org_id, order_id) REFERENCES sales.orders (org_id, order_id)
);

ALTER TABLE sales.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.imports FORCE ROW LEVEL SECURITY;
ALTER TABLE sales.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.import_rows FORCE ROW LEVEL SECURITY;

CREATE POLICY company_isolation ON sales.imports TO stockroom_connector, stockroom_migrator
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY company_isolation ON sales.import_rows TO stockroom_connector, stockroom_migrator
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

REVOKE ALL ON sales.imports, sales.import_rows FROM PUBLIC;
GRANT SELECT, INSERT ON sales.imports, sales.import_rows TO stockroom_connector;
GRANT UPDATE (refusal_reason) ON sales.imports TO stockroom_connector;
GRANT UPDATE (status, order_id, reason) ON sales.import_rows TO stockroom_connector;
