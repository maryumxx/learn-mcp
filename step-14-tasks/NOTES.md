# Step 14 build notes

Stockroom exposes the sales report Workflow as an MCP task and keeps the start and status tools available for clients without Tasks. Multi-year requests ask the report starter to confirm the range. The React status widget checks progress and displays the published totals.

Type checking and all 16 Worker tests passed. The protocol test verified capability negotiation, the fallback, cross-company refusal and cancellation invoking Workflow termination. Cloudflare deployment and client verification are pending.
