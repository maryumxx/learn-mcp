SET LOCAL ROLE stockroom_migrator;

CREATE TABLE sales.events (
  org_id text NOT NULL,
  position bigint NOT NULL CHECK (position > 0),
  event_id text NOT NULL,
  name text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, position),
  UNIQUE (org_id, event_id)
);
CREATE INDEX events_by_name ON sales.events (org_id, name, position);

ALTER TABLE sales.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.events FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON sales.events TO stockroom_connector, stockroom_migrator
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

REVOKE ALL ON sales.events FROM PUBLIC;
GRANT SELECT, INSERT ON sales.events TO stockroom_connector;
