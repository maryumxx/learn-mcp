CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
  org_id text NOT NULL,
  order_id text NOT NULL,
  source_line integer NOT NULL CHECK (source_line > 0),
  sold_on date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_city text NOT NULL,
  product_ids text NOT NULL CHECK (cardinality(string_to_array(product_ids, '|')) BETWEEN 1 AND 99),
  product_names text NOT NULL,
  category_ids text NOT NULL,
  category_names text NOT NULL,
  departments text NOT NULL,
  catalog_prices text NOT NULL,
  unit_prices text NOT NULL,
  quantities text NOT NULL,
  PRIMARY KEY (org_id, order_id, source_line)
);

-- A year of fictional distributor orders, with two spreadsheet rows per order.
WITH customers(customer_no, id, name, email, city) AS (
  VALUES
    (0, 'C001', 'Karachi Foods', 'sales@karachi-foods.example', 'Karachi'),
    (1, 'C002', 'Lahore Traders', 'sales@lahore-traders.example', 'Lahore'),
    (2, 'C003', 'Capital Mart', 'sales@capital-mart.example', 'Islamabad'),
    (3, 'C004', 'Pindi Retail', 'sales@pindi-retail.example', 'Rawalpindi')
), products(product_no, id, name, category_id, category_name, department, price) AS (
  VALUES
    (0, 'P001', 'Basmati Rice 5 kg', 'A', 'Pantry', 'Groceries', 1750),
    (1, 'P002', 'Black Tea 500 g', 'A', 'Pantry', 'Groceries', 1250),
    (2, 'P003', 'Mango Juice 1 L', 'B', 'Beverages', 'Groceries', 390),
    (3, 'P004', 'Sparkling Water 500 mL', 'B', 'Beverages', 'Groceries', 190),
    (4, 'P005', 'Dish Soap 500 mL', 'C', 'Cleaning', 'Household', 490),
    (5, 'P006', 'Laundry Powder 1 kg', 'C', 'Cleaning', 'Household', 860)
)
INSERT INTO staging.flat_sales
SELECT 'stockroom-demo', 'ORD-' || lpad((m * 4 + c.customer_no + 1)::text, 4, '0'), line,
       (DATE '2026-01-01' + m * INTERVAL '1 month' + (c.customer_no * 6 + 3) * INTERVAL '1 day')::date,
       c.id, c.name, c.email, CASE WHEN m = 0 AND c.customer_no = 0 THEN 'Lahore' ELSE c.city END,
       p.id, p.name, p.category_id, p.category_name, p.department,
       (p.price + CASE WHEN m >= 6 THEN 100 ELSE 0 END)::text,
       (p.price + CASE WHEN m >= 6 THEN 100 ELSE 0 END - (line - 1) * 50)::text,
       (4 + (m + c.customer_no + line) % 7)::text
FROM generate_series(0, 11) AS month(m)
CROSS JOIN customers c
CROSS JOIN generate_series(1, 2) AS item(line)
JOIN products p ON p.product_no = (m + c.customer_no + line - 1) % 6;

-- Some spreadsheet cells contain an entire bundle instead of one value.
INSERT INTO staging.flat_sales VALUES
  ('stockroom-demo', 'ORD-0001', 3, DATE '2026-01-04', 'C001', 'Karachi Foods',
   'sales@karachi-foods.example', 'Lahore', 'P003|P004', 'Mango Juice 1 L|Sparkling Water 500 mL',
   'B|B', 'Beverages|Beverages', 'Groceries|Groceries', '390|190', '370|180', '5|8'),
  ('stockroom-demo', 'ORD-0048', 3, DATE '2026-12-22', 'C004', 'Pindi Retail',
   'sales@pindi-retail.example', 'Rawalpindi', 'P005|P006', 'Dish Soap 500 mL|Laundry Powder 1 kg',
   'C|C', 'Cleaning|Cleaning', 'Household|Household', '590|960', '570|900', '7|6');
