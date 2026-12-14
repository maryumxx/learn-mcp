export const questions = [
  "monthly_revenue", "top_products", "top_customers", "revenue_by_city", "revenue_by_category",
  "order_count_by_month", "average_order_value", "units_by_product", "top_orders", "revenue_summary",
] as const;

const lines = `WITH lines AS (
  SELECT o.order_id, o.sold_on, c.customer_id, c.name AS customer, c.city,
         p.product_id, p.name AS product, a.category_id, a.name AS category,
         i.quantity, i.quantity * i.unit_price AS revenue
  FROM sales.orders o
  JOIN sales.order_items i USING (org_id, order_id)
  JOIN sales.customers c USING (org_id, customer_id)
  JOIN sales.products p USING (org_id, product_id)
  JOIN sales.categories a USING (org_id, category_id)
  WHERE o.org_id = $1 AND ($2::date IS NULL OR o.sold_on >= $2)
    AND ($3::date IS NULL OR o.sold_on <= $3)
)`;

const byOrder = `, order_totals AS (
  SELECT order_id, sold_on, customer, sum(revenue) AS revenue
  FROM lines GROUP BY order_id, sold_on, customer
)`;

export const questionSql: Record<typeof questions[number], string> = {
  monthly_revenue: `${lines}
    SELECT to_char(sold_on, 'YYYY-MM') AS month, round(sum(revenue), 2)::text AS revenue
    FROM lines GROUP BY month ORDER BY month LIMIT $4`,
  top_products: `${lines}
    SELECT product_id, product, round(sum(revenue), 2)::text AS revenue
    FROM lines GROUP BY product_id, product ORDER BY sum(revenue) DESC, product_id LIMIT $4`,
  top_customers: `${lines}
    SELECT customer_id, customer, round(sum(revenue), 2)::text AS revenue
    FROM lines GROUP BY customer_id, customer ORDER BY sum(revenue) DESC, customer_id LIMIT $4`,
  revenue_by_city: `${lines}
    SELECT city, round(sum(revenue), 2)::text AS revenue
    FROM lines GROUP BY city ORDER BY sum(revenue) DESC, city LIMIT $4`,
  revenue_by_category: `${lines}
    SELECT category_id, category, round(sum(revenue), 2)::text AS revenue
    FROM lines GROUP BY category_id, category ORDER BY sum(revenue) DESC, category_id LIMIT $4`,
  order_count_by_month: `${lines}
    SELECT to_char(sold_on, 'YYYY-MM') AS month, count(DISTINCT order_id)::integer AS orders
    FROM lines GROUP BY month ORDER BY month LIMIT $4`,
  average_order_value: `${lines}${byOrder}
    SELECT count(*)::integer AS orders, round(avg(revenue), 2)::text AS average_order_value
    FROM order_totals LIMIT $4`,
  units_by_product: `${lines}
    SELECT product_id, product, sum(quantity)::integer AS units
    FROM lines GROUP BY product_id, product ORDER BY sum(quantity) DESC, product_id LIMIT $4`,
  top_orders: `${lines}${byOrder}
    SELECT order_id, sold_on::text AS sold_on, customer, round(revenue, 2)::text AS revenue
    FROM order_totals ORDER BY order_totals.revenue DESC, order_id LIMIT $4`,
  revenue_summary: `${lines}
    SELECT count(DISTINCT order_id)::integer AS orders, coalesce(sum(quantity), 0)::integer AS units,
           round(coalesce(sum(revenue), 0), 2)::text AS revenue
    FROM lines LIMIT $4`,
};

export const flatRevenueByCity = `
  SELECT f.customer_city AS city, round(sum(item.qty::integer * item.price::numeric), 2)::text AS revenue
  FROM staging.flat_sales f
  CROSS JOIN LATERAL unnest(string_to_array(f.quantities, '|'), string_to_array(f.unit_prices, '|')) AS item(qty, price)
  WHERE f.org_id = $1 AND ($2::date IS NULL OR f.sold_on >= $2) AND ($3::date IS NULL OR f.sold_on <= $3)
  GROUP BY f.customer_city ORDER BY sum(item.qty::integer * item.price::numeric) DESC, f.customer_city LIMIT $4`;

export const flatAnomalies = `
  WITH scoped AS (
    SELECT customer_id, customer_city, product_ids FROM staging.flat_sales
    WHERE org_id = $1 AND ($2::date IS NULL OR sold_on >= $2) AND ($3::date IS NULL OR sold_on <= $3)
  ), conflicts AS (
    SELECT customer_id, array_agg(DISTINCT customer_city ORDER BY customer_city) AS cities
    FROM scoped GROUP BY customer_id HAVING count(DISTINCT customer_city) > 1
    ORDER BY customer_id LIMIT 10
  )
  SELECT (SELECT count(*)::integer FROM scoped WHERE strpos(product_ids, '|') > 0) AS "bundledRows",
         coalesce((SELECT jsonb_agg(conflicts ORDER BY customer_id) FROM conflicts), '[]'::jsonb) AS "conflictingCities"`;

export const schemaSql = `
  WITH tenant_counts AS (
    SELECT 'customers' AS name, count(*)::integer AS records FROM sales.customers WHERE org_id = $1
    UNION ALL SELECT 'categories', count(*)::integer FROM sales.categories WHERE org_id = $1
    UNION ALL SELECT 'products', count(*)::integer FROM sales.products WHERE org_id = $1
    UNION ALL SELECT 'orders', count(*)::integer FROM sales.orders WHERE org_id = $1
    UNION ALL SELECT 'order_items', count(*)::integer FROM sales.order_items WHERE org_id = $1
  )
  SELECT counts.name, counts.records,
         (SELECT jsonb_agg(jsonb_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod),
                                             'nullable', NOT a.attnotnull) ORDER BY a.attnum)
          FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
         (SELECT jsonb_agg(pg_get_constraintdef(k.oid) ORDER BY k.conname)
          FROM pg_catalog.pg_constraint k WHERE k.conrelid = c.oid AND k.contype IN ('p', 'u', 'f')) AS keys
  FROM tenant_counts counts
  JOIN pg_catalog.pg_namespace n ON n.nspname = 'sales'
  JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid AND c.relname = counts.name
  ORDER BY counts.name`;
