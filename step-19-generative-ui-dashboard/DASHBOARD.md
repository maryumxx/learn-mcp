# Stockroom dashboard intents

| Request | Tool or skill | Interface |
| --- | --- | --- |
| Give me the sales headline for a period | `show_sales_kpis` | KPI cards |
| Show average order value | `show_sales_kpis` | KPI cards |
| Chart the trend month by month | `get_sales_summary` with `groupBy=month` | Sales chart |
| Show best-selling products by revenue | `get_sales_summary` with `groupBy=product` | Sales chart |
| Show top customers by revenue | `get_sales_summary` with `groupBy=customer` | Sales chart |
| Show the latest individual orders | `list_orders` | Orders table |
| Look up a particular order | `list_orders` with the order ID | Orders table |
| Let me fill in an order | `open_order_form` | Order form |
| Check a saved report | `get_report_status` | Report card |
| Prepare a monthly review | `monthly-sales-review` chooses KPI cards, charts or order detail | Scoped views based on the requested comparison |

The general selection set remains available with `npm run evals -- --general`. The 20 dashboard cases are the default. Record interactive client results after running the cases, including rendering and widget actions.
