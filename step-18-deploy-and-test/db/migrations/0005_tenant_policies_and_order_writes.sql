ALTER TABLE sales.orders
  ADD COLUMN external_reference text,
  ADD COLUMN request_hash text,
  ADD COLUMN created_by text,
  ADD CONSTRAINT orders_company_reference_unique UNIQUE (org_id, external_reference),
  ADD CONSTRAINT orders_write_metadata_check CHECK (
    (external_reference IS NULL AND request_hash IS NULL AND created_by IS NULL)
    OR (external_reference IS NOT NULL AND request_hash IS NOT NULL AND created_by IS NOT NULL)
  );

-- The Hyperdrive login inherits this role. It never owns the tables.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector NOLOGIN;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_reader') THEN
    REVOKE ALL ON SCHEMA sales, staging FROM stockroom_reader;
    REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM stockroom_reader;
  END IF;
END
$role$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA sales, staging FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA sales, staging, public FROM PUBLIC, stockroom_connector;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_connector;
GRANT SELECT ON sales.customers, sales.categories, sales.products, sales.orders,
  sales.order_items, staging.flat_sales TO stockroom_connector;
GRANT INSERT ON sales.orders, sales.order_items TO stockroom_connector;

DO $policies$
DECLARE business_table regclass;
BEGIN
  FOREACH business_table IN ARRAY ARRAY[
    'sales.customers', 'sales.categories', 'sales.products', 'sales.orders', 'sales.order_items',
    'staging.flat_sales', 'staging.sales_lines_1nf', 'staging.orders_2nf', 'staging.products_2nf',
    'staging.order_items_2nf', 'staging.seeded_companies'
  ]::regclass[]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    EXECUTE format($sql$
      CREATE POLICY company_isolation ON %s TO stockroom_connector, %I
      USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
      WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
    $sql$, business_table, current_user);
    EXECUTE format('REVOKE TRUNCATE ON TABLE %s FROM %I, stockroom_connector', business_table, current_user);
  END LOOP;
END
$policies$;
