CREATE TABLE staging.orders_2nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  sold_on date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.products_2nf (
  org_id text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  category_id text NOT NULL,
  category_name text NOT NULL,
  department text NOT NULL,
  catalog_price numeric(12, 2) NOT NULL CHECK (catalog_price >= 0),
  PRIMARY KEY (org_id, product_id)
);

CREATE TABLE staging.order_items_2nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  line_no integer NOT NULL CHECK (line_no > 0),
  product_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES staging.orders_2nf (org_id, order_id),
  FOREIGN KEY (org_id, product_id) REFERENCES staging.products_2nf (org_id, product_id)
);

INSERT INTO staging.orders_2nf
SELECT DISTINCT ON (org_id, order_id) org_id, order_id, sold_on, customer_id, customer_name, customer_email, customer_city
FROM staging.sales_lines_1nf
ORDER BY org_id, order_id, line_no;

INSERT INTO staging.products_2nf
SELECT DISTINCT ON (org_id, product_id) org_id, product_id, product_name, category_id, category_name, department, catalog_price
FROM staging.sales_lines_1nf
ORDER BY org_id, product_id, sold_on DESC, order_id DESC, line_no DESC;

INSERT INTO staging.order_items_2nf
SELECT org_id, order_id, line_no, product_id, quantity, unit_price FROM staging.sales_lines_1nf;
