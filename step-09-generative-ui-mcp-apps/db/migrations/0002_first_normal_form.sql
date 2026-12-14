CREATE TABLE staging.sales_lines_1nf (
  org_id text NOT NULL,
  order_id text NOT NULL,
  line_no integer NOT NULL,
  sold_on date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_id text NOT NULL,
  product_name text NOT NULL,
  category_id text NOT NULL,
  category_name text NOT NULL,
  department text NOT NULL,
  catalog_price numeric(12, 2) NOT NULL CHECK (catalog_price >= 0),
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, line_no)
);

-- Expand each bundle by matching values at the same position in its columns.
INSERT INTO staging.sales_lines_1nf
SELECT f.org_id, f.order_id, f.source_line * 100 + item.position, f.sold_on,
       f.customer_id, f.customer_name, f.customer_email, f.customer_city,
       item.product_id, item.product_name, item.category_id, item.category_name, item.department,
       item.catalog_price::numeric, item.unit_price::numeric, item.quantity::integer
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_ids, '|'), string_to_array(f.product_names, '|'),
  string_to_array(f.category_ids, '|'), string_to_array(f.category_names, '|'),
  string_to_array(f.departments, '|'), string_to_array(f.catalog_prices, '|'),
  string_to_array(f.unit_prices, '|'), string_to_array(f.quantities, '|')
) WITH ORDINALITY AS item(product_id, product_name, category_id, category_name, department,
                         catalog_price, unit_price, quantity, position);
