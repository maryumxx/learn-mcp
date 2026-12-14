CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;
GRANT EXECUTE ON FUNCTION public.vector(public.vector, integer, boolean),
  public.cosine_distance(public.vector, public.vector) TO stockroom_connector;
SET LOCAL ROLE stockroom_migrator;

CREATE TABLE sales.policy_documents (
  org_id text NOT NULL,
  document_id text NOT NULL,
  title text NOT NULL,
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE sales.policy_passages (
  org_id text NOT NULL,
  document_id text NOT NULL,
  line integer NOT NULL CHECK (line > 0),
  content text NOT NULL,
  embedding public.vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES sales.policy_documents (org_id, document_id) ON DELETE CASCADE
);

ALTER TABLE sales.products ADD COLUMN description text;
ALTER TABLE sales.products ADD COLUMN description_embedding public.vector(1024);

SELECT set_config('app.tenant_id', 'stockroom-demo', true);
INSERT INTO sales.categories (org_id, category_id, name, department)
  VALUES ('stockroom-demo', 'E', 'Cold storage', 'Equipment') ON CONFLICT DO NOTHING;
INSERT INTO sales.products (org_id, product_id, name, category_id, catalog_price)
  VALUES ('stockroom-demo', 'P007', 'Insulated Cold Chain Carrier', 'E', 9200) ON CONFLICT DO NOTHING;

ALTER TABLE sales.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON sales.policy_documents TO stockroom_connector, stockroom_migrator
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE sales.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_passages FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON sales.policy_passages TO stockroom_connector, stockroom_migrator
  USING (org_id = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.tenant_id', true), ''));

GRANT SELECT, INSERT, UPDATE ON sales.policy_documents TO stockroom_connector;
GRANT SELECT, INSERT, DELETE ON sales.policy_passages TO stockroom_connector;
GRANT UPDATE (description, description_embedding) ON sales.products TO stockroom_connector;
REVOKE ALL ON sales.policy_documents, sales.policy_passages FROM PUBLIC;
REVOKE TRUNCATE ON sales.policy_documents, sales.policy_passages FROM stockroom_connector, stockroom_migrator;

-- Small tenant datasets may still be faster with exact scans of the primary key range.
CREATE INDEX policy_passage_vector_idx ON sales.policy_passages USING hnsw (embedding public.vector_cosine_ops);
CREATE INDEX product_description_vector_idx ON sales.products USING hnsw (description_embedding public.vector_cosine_ops);
