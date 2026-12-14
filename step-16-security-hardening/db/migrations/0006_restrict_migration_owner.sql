-- Neon-created admin roles can have BYPASSRLS. Use one only to bootstrap this owner.
CREATE ROLE stockroom_migrator NOLOGIN;
GRANT stockroom_migrator TO CURRENT_USER;
GRANT CONNECT, CREATE ON DATABASE stockroom TO stockroom_migrator;
GRANT USAGE, CREATE ON SCHEMA public TO stockroom_migrator;

ALTER SCHEMA sales OWNER TO stockroom_migrator;
ALTER SCHEMA staging OWNER TO stockroom_migrator;
ALTER TABLE public.stockroom_schema_migrations OWNER TO stockroom_migrator;
ALTER DEFAULT PRIVILEGES FOR ROLE stockroom_migrator REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $owner$
DECLARE business_table regclass;
BEGIN
  FOREACH business_table IN ARRAY ARRAY[
    'sales.customers', 'sales.categories', 'sales.products', 'sales.orders', 'sales.order_items',
    'staging.flat_sales', 'staging.sales_lines_1nf', 'staging.orders_2nf', 'staging.products_2nf',
    'staging.order_items_2nf', 'staging.seeded_companies'
  ]::regclass[]
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO stockroom_migrator', business_table);
    EXECUTE format('ALTER POLICY company_isolation ON %s TO stockroom_connector, stockroom_migrator', business_table);
    EXECUTE format('REVOKE TRUNCATE ON TABLE %s FROM stockroom_migrator, stockroom_connector', business_table);
  END LOOP;
END
$owner$;
