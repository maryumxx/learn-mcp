CREATE SCHEMA sales;

CREATE TABLE staging.seeded_companies (
  org_id text PRIMARY KEY CHECK (org_id <> ''),
  seeded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sales.customers (
  org_id text NOT NULL CHECK (org_id <> ''),
  customer_id text NOT NULL,
  name text NOT NULL CHECK (name <> ''),
  email text NOT NULL,
  city text NOT NULL CHECK (city <> ''),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE sales.categories (
  org_id text NOT NULL CHECK (org_id <> ''),
  category_id text NOT NULL,
  name text NOT NULL CHECK (name <> ''),
  department text NOT NULL CHECK (department <> ''),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE sales.products (
  org_id text NOT NULL CHECK (org_id <> ''),
  product_id text NOT NULL,
  name text NOT NULL CHECK (name <> ''),
  category_id text NOT NULL,
  catalog_price numeric(12, 2) NOT NULL CHECK (catalog_price >= 0),
  PRIMARY KEY (org_id, product_id),
  FOREIGN KEY (org_id, category_id) REFERENCES sales.categories (org_id, category_id)
);

CREATE TABLE sales.orders (
  org_id text NOT NULL CHECK (org_id <> ''),
  order_id text NOT NULL,
  customer_id text NOT NULL,
  sold_on date NOT NULL CHECK (isfinite(sold_on)),
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES sales.customers (org_id, customer_id)
);

CREATE TABLE sales.order_items (
  org_id text NOT NULL CHECK (org_id <> ''),
  order_id text NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  product_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES sales.orders (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES sales.products (org_id, product_id)
);

CREATE INDEX orders_by_date ON sales.orders (org_id, sold_on, order_id);
CREATE INDEX orders_by_customer ON sales.orders (org_id, customer_id);
CREATE INDEX items_by_product ON sales.order_items (org_id, product_id);
CREATE INDEX products_by_category ON sales.products (org_id, category_id);

-- The most recent shipment determines the reporting city for the demo customer.
INSERT INTO sales.customers
SELECT DISTINCT ON (org_id, customer_id) org_id, customer_id, customer_name, customer_email, customer_city
FROM staging.orders_2nf
ORDER BY org_id, customer_id, sold_on DESC, order_id DESC;

INSERT INTO sales.categories
SELECT DISTINCT ON (org_id, category_id) org_id, category_id, category_name, department
FROM staging.products_2nf
ORDER BY org_id, category_id, product_id;

INSERT INTO sales.products
SELECT org_id, product_id, product_name, category_id, catalog_price FROM staging.products_2nf;

INSERT INTO sales.orders
SELECT org_id, order_id, customer_id, sold_on FROM staging.orders_2nf;

INSERT INTO sales.order_items
SELECT org_id, order_id, line_no, product_id, quantity, unit_price FROM staging.order_items_2nf;
