# Stockroom observability

In Cloudflare, open the Step 17 Worker and select **Observability**. Filter Logs by `event=stockroom.mcp` and by tool, outcome, or a verified company key. The audit record shows the HTTP status, elapsed time, and whether the response requested confirmation. It records neither tool arguments nor authorization headers.

Use **Traces** to open a sampled `/mcp` request and inspect the MCP, database and queue spans. Cloudflare also shows binding-level spans. For background imports, look at the consumer's queue invocations and dead-letter queue. For reports, open the Workflow instance using the run ID from `get_report_status` and look at its completed steps and retries.

Check the Worker metrics for request errors, rate limits and latency. Compare changes against the same traffic and trace-sampling settings. [Cloudflare Workers traces](https://developers.cloudflare.com/workers/observability/traces/)
