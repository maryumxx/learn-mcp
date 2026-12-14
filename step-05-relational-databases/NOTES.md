[Live MCP endpoint](https://learn-mcp-step-05.maryumxx-mcp-bootcamp.workers.dev/mcp)

# Step 05 sales database

## From the spreadsheet to 3NF

| Migration | What changes | What it fixes |
| --- | --- | --- |
| `0001_flat_sales.sql` | Loads 98 fictional rows covering January through December 2026. | The raw sheet repeats customer and product details. Two rows pack multiple products into cells. Karachi Foods appears with both Karachi and Lahore as its city. |
| `0002_first_normal_form.sql` | Expands each bundle into individual rows in `staging.sales_lines_1nf`. | Columns such as `product_ids`, `unit_prices` and `quantities` now hold one value per cell. The 98 source rows become 100 order items. |
| `0003_second_normal_form.sql` | Creates separate order, product and line tables in `staging`. | The order date depends on the order, and the product name depends on the product. Quantity and the selling price belong to the individual order line. |
| `0004_third_normal_form.sql` | Moves customer and category details into their own tables in `sales`. | An order points to a customer, and a product points to a category. To resolve the conflicting city in this fixture, the migration takes the customer details from their most recent order. |

An order item's `unit_price` records the agreed price when the sale happened. A product's `catalog_price` can change without changing past revenue. All five sales tables include `org_id` in their primary keys. The foreign keys also include `org_id`, so an order cannot reference a customer in another company.

```mermaid
erDiagram
    CUSTOMERS ||--o{ ORDERS : places
    CATEGORIES ||--o{ PRODUCTS : groups
    ORDERS ||--o{ ORDER_ITEMS : contains
    PRODUCTS ||--o{ ORDER_ITEMS : appears_in
    CUSTOMERS {
        text org_id PK
        text customer_id PK
        text city
    }
    CATEGORIES {
        text org_id PK
        text category_id PK
        text name
    }
    PRODUCTS {
        text org_id PK, FK
        text product_id PK
        text category_id FK
        numeric catalog_price
    }
    ORDERS {
        text org_id PK, FK
        text order_id PK
        text customer_id FK
        date sold_on
    }
    ORDER_ITEMS {
        text org_id PK, FK
        text order_id PK, FK
        int line_no PK
        text product_id FK
        int quantity
        numeric unit_price
    }
```

## Spreadsheet anomalies

- **Update**. Karachi Foods has two cities in the flat table. Grouping by `customer_id` and counting distinct `customer_city` values exposes the conflict. Normalizing the city moves PKR 19,240 in reported revenue from Lahore to Karachi while the overall total stays at PKR 572,730.
- **Insert**. A product in the flat table needs a non-null order, date and customer. `sales.products` can represent a product before anyone buys it.
- **Delete**. If the sheet loses the last order row mentioning a product, it also loses the product details. In the normalized design, order lines and catalog products are separate records.

## Neon setup and verification

- All four migrations ran on an offline Postgres engine. The final fixture has 48 orders, 100 order items and 715 units sold. All ten fixed SQL questions returned results. A company with zero seeded rows saw zero sales, and Postgres rejected a foreign key pointing at another company's customer.
- The separate Free Neon project is `learn-mcp-bootcamp`. Its `step-05-dev` branch was created from `step-05` and received all four migrations. The migration runner confirmed no changes were needed on a second run.
- The Worker uses the `@neondatabase/serverless` HTTP driver with `NEON_URL` in `.dev.vars`. The development `stockroom_reader` role passed all ten sales queries over Neon HTTPS and lacked write and schema-creation privileges. The migration and seed scripts get the separate direct `NEON_MIGRATION_URL` from the ignored `db/.env` file. [Neon serverless driver](https://neon.com/docs/serverless/serverless-driver)
- Run `npm run dev -- --port 8791` for local development. `npm run db:migrate` records the checksums of applied SQL files. `npm run db:seed -- <company-id>` copies the fictional sales into an empty test company. The MCP tools take company identity from the verified sign-in context.
- TypeScript and all six Workers tests passed. In a separate HTTP test, two fictional users signed in with different personal companies. The seeded company returned five schema tables and PKR 572,730.00 across 48 orders. The unseeded company returned zero orders. The comparison tool reported the two bundled rows and the two cities recorded for Karachi Foods. Seeding the same test company a second time left the totals unchanged.

## Cloudflare deployment

- The Worker `learn-mcp-step-05` is deployed to the Panaversity MCP Bootcamp account. The separate `learn-mcp-step-05-auth` D1 database has both auth migrations. The stable `step-05` Neon branch has all four sales migrations and a read-only Worker role. Cloudflare stores the application and auth credentials as Worker secrets.
- The public HTTPS endpoint rejected a request without a token and completed OAuth for two fictional users. All three sales tools worked after sign-in. The seeded company saw 48 orders and PKR 572,730.00 in revenue. The unseeded company saw zero orders. A second seed run left the totals unchanged.
- The learner signed in to **Stockroom Sales** in ChatGPT. After the fictional sales were seeded into their personal company, they confirmed the plugin returned the expected totals of 48 orders, 715 units, and PKR 572,730.00 in revenue.
- The Claude check passed on 14 December 2026: the `step 5` connector explained the five tables ([schema](claude-schema.png)) and showed monthly revenue for 2026 totalling PKR 572,730 ([chart](claude.png)).
- ChatGPT explained the same design ([schema](chatgpt-schema.png)) and showed the same monthly revenue and total ([chart](chatgpt.png)).

## Release notes before deployment

Added a Neon database and three read only MCP tools to explain the schema, answer sales questions, and compare spreadsheet totals with the normalized data

i ran all 6 tests and checked the numbers in neon it showed 48 orders, 715 units and PKR 572,730.00 in revenue, which matched the expected result

Cloudflare deployment and ChatGPT testing are pending

## Reflection

- I learned nothing speicific. knew it before,
- nothing was hard,
- i think i would be more interested in knowing why it made me reconnect the plugin when i already signed in and connected it
