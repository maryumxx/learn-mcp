# Step 15 build notes

Stockroom emits `order.created` and `sales.threshold_reached` through a Cloudflare queue. It supports Events polling and signs cursors for the current company, user and event type. Clients without polling can call `list_recent_events`. A manager can use the monthly threshold event to start a sales report and open its status widget.

The type check and all 17 Worker tests passed. Local Postgres verified monthly threshold handling, duplicate delivery, current membership and tenant isolation. A protocol test rejected a cursor from another company.

Cloudflare deployment and client verification are pending. The client support matrix lists ChatGPT Events as webhook-only, so the fallback tool is the relevant check there. [MCP extension support matrix](https://modelcontextprotocol.io/extensions/client-matrix)
