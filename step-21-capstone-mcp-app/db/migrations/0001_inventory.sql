CREATE ROLE stockroom_connector NOLOGIN;
CREATE ROLE stockroom_migrator NOLOGIN;
GRANT stockroom_migrator TO CURRENT_USER;
CREATE SCHEMA inventory AUTHORIZATION stockroom_migrator;
SET LOCAL ROLE stockroom_migrator;

CREATE TABLE inventory.products (
  org_id text NOT NULL,
  sku text NOT NULL,
  name text NOT NULL,
  reorder_point integer NOT NULL CHECK (reorder_point >= 0),
  PRIMARY KEY (org_id, sku)
);
CREATE TABLE inventory.suppliers (
  org_id text NOT NULL,
  supplier_id text NOT NULL,
  name text NOT NULL,
  lead_days integer NOT NULL CHECK (lead_days >= 0),
  ordering_terms text NOT NULL,
  PRIMARY KEY (org_id, supplier_id)
);
CREATE TABLE inventory.supplier_catalog (
  org_id text NOT NULL,
  supplier_id text NOT NULL,
  sku text NOT NULL,
  unit_cost numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, supplier_id, sku),
  FOREIGN KEY (org_id, supplier_id) REFERENCES inventory.suppliers(org_id, supplier_id),
  FOREIGN KEY (org_id, sku) REFERENCES inventory.products(org_id, sku)
);
CREATE TABLE inventory.purchase_orders (
  org_id text NOT NULL,
  order_id uuid NOT NULL,
  supplier_id text NOT NULL,
  reference text NOT NULL,
  created_by text NOT NULL,
  fingerprint text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'received', 'cancelled')),
  placed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, order_id),
  UNIQUE (org_id, reference),
  FOREIGN KEY (org_id, supplier_id) REFERENCES inventory.suppliers(org_id, supplier_id)
);
CREATE TABLE inventory.purchase_items (
  org_id text NOT NULL,
  order_id uuid NOT NULL,
  sku text NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  unit_cost numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, order_id, sku),
  FOREIGN KEY (org_id, order_id) REFERENCES inventory.purchase_orders(org_id, order_id),
  FOREIGN KEY (org_id, sku) REFERENCES inventory.products(org_id, sku)
);
CREATE TABLE inventory.stock_movements (
  org_id text NOT NULL,
  movement_id text NOT NULL,
  sku text NOT NULL,
  delta integer NOT NULL CHECK (delta <> 0),
  order_id uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, sku) REFERENCES inventory.products(org_id, sku),
  FOREIGN KEY (org_id, order_id) REFERENCES inventory.purchase_orders(org_id, order_id)
);
CREATE INDEX stock_movements_by_product ON inventory.stock_movements(org_id, sku);
CREATE INDEX purchases_by_company_and_date ON inventory.purchase_orders(org_id, placed_at DESC);

GRANT USAGE ON SCHEMA inventory TO stockroom_connector;
GRANT SELECT ON ALL TABLES IN SCHEMA inventory TO stockroom_connector;
GRANT INSERT ON inventory.purchase_orders, inventory.purchase_items, inventory.stock_movements TO stockroom_connector;
GRANT UPDATE (status) ON inventory.purchase_orders TO stockroom_connector;

DO $policies$
DECLARE company_table regclass;
BEGIN
  FOREACH company_table IN ARRAY ARRAY['inventory.products', 'inventory.suppliers', 'inventory.supplier_catalog',
    'inventory.purchase_orders', 'inventory.purchase_items', 'inventory.stock_movements']::regclass[]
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
