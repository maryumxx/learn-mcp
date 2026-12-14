[Live MCP endpoint](https://learn-mcp-step-06.maryumxx-mcp-bootcamp.workers.dev/mcp)

# Step 06 production data tools

- `list_orders` pages through orders and accepts date, customer and product filters. `get_sales_summary` groups revenue by month, product or customer. `create_order` saves the order and its items together. It copies the catalog price at the time of purchase and uses the company and order reference to prevent duplicate orders on retries.
- Every sales tool runs inside a transaction that sets the company from the verified sign-in. Neon enforces row-level security on all 11 business tables. The Worker login can read the six tables used by its tools and insert into the two order tables. The migration owner is a separate role without `BYPASSRLS`. The isolation test showed that Neon's original owner login bypassed the policies. [PostgreSQL row security policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- The `step-06` Neon branch was created from `step-05`. Local development and tests use `step-06-dev`, which has both Step 06 migrations. Production uses Hyperdrive to reuse database connections. Query caching is disabled because the same SQL can return different rows depending on the company set in the transaction. [Hyperdrive query caching](https://developers.cloudflare.com/hyperdrive/concepts/query-caching/)

## Verification

- `npm run typecheck`, all seven Workers tests, and `npm run db:test-isolation` passed. The matrix used two fictional companies. Queries outside the tenant transaction saw zero rows, unfiltered queries inside it saw only the signed-in company's rows, and a cross-company insert was rejected. The check confirmed explicit matching `WITH CHECK` policies on all 11 tables and flagged one deliberately omitted on a temporary table. Running `npm run db:migrate` again reported that all migrations were already applied.
- The local MCP endpoint completed OAuth and returned 48 seeded orders, two distinct pages, a filtered order list, and 12 monthly summaries. An order with an invalid item rolled back and left the count at 48. Two simultaneous calls for the same valid order produced one new order, bringing the count to 49. The second company saw zero orders and received the same missing-record message.
- `npm run dev -- --port 8792` runs the local Worker at `http://127.0.0.1:8792/mcp`. The local compatibility date is 2026-12-06, the newest date supported by the installed runtime. The deployment configuration uses 2026-12-07.

## Cloudflare deployment

- The two production migrations applied to `step-06`. The restricted migration owner and Worker login returned zero rows outside a company. The Worker login found 48 demo orders with the company set. The separate `learn-mcp-step-06-auth` D1 database received both auth migrations.
- The deployed Worker has the `HYPERDRIVE` binding for `learn-mcp-step-06-db`. Cloudflare confirmed its origin is the direct Step 06 Neon endpoint using the restricted Worker login and its query cache is disabled. To check traffic, open the `learn-mcp-step-06-db` configuration in the Cloudflare dashboard and look at the query count after a sales call. [Hyperdrive metrics and analytics](https://developers.cloudflare.com/hyperdrive/observability/metrics/)
- The public endpoint challenged unauthenticated requests and completed OAuth for two fictional test companies. The seeded company returned 48 orders, two distinct pages, a filtered list, and 12 monthly summaries. The failed order left the count at 48. Two simultaneous retries of a valid order produced one new order. The unseeded company saw zero orders.
- The learner signed in from ChatGPT. Their Step 06 personal company was seeded and verified in Neon at 48 orders, 715 units, and PKR 572,730.00 in revenue. Their connection granted `sales:read` and issued no refresh token.
- The learner tested pagination in ChatGPT. Page 2 returned five orders, `ORD-0043` through `ORD-0039`, and the learner confirmed that none repeated from Page 1. They also confirmed the 2026 sales summary matched the expected result. On 14 December the learner also paged through ten orders in Claude. Screenshots of paging are in `claude.png` and `chatgpt.png`.
- **Not working yet:** creating an order from the learner's own Claude and ChatGPT sessions. Claude refused it because the connection had only read access (`claude-refused.png`). ChatGPT showed reconnect errors and gave no reply. No order was confirmed in either app, so the order screenshots are missing.
- The live Worker now returns an OAuth challenge requesting `sales:write` when a read-only client calls `create_order`. The Stockroom consent page describes the requested access in words. A live test with a fictional company verified that the client could retain read access, obtain write access and a refresh token after consent, and retry an order without duplicating it. [MCP step-up authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization#step-up-authorization-flow)

## Reflection

- **What I learned:** Read and write permissions are required separately, because they are separate tiers of permission.
- **What was hard:** Nothing felt hard. I tried making orders in ChatGPT and Claude. Claude was fast and its tests went well, apart from creating the order. ChatGPT asked me to reconnect, and when I tried, it kept saying the browser does not support this URL, so I could not run that test there.
- **What I will learn next:** I still don't understand why reconnecting did not work, and I will look into it.
