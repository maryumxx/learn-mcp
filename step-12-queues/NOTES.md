# Step 12 build notes

Stockroom accepts up to 500 CSV rows per import, queues chunks of 50 and tracks each row in Postgres. Use the same CSV to retry submission. The queue retries temporary failures three times before handing the message to the dead-letter queue. Business errors appear in `get_import_status`.

All 15 Worker tests passed. The local Postgres integration check verified tenant isolation, duplicate delivery, failed rows and dead-letter handling. It also simulated a membership removal between batches and verified that no remaining orders were written.

Cloudflare deployment and client verification are pending. The production queue names are `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq`. Create them with `wrangler queues create <name>` when deploying this step.

With client support for direct uploads, the Worker could issue a short-lived upload URL for a company-scoped R2 object. The import tool would receive a reference to the uploaded file while applying the same ownership checks and background processing.
