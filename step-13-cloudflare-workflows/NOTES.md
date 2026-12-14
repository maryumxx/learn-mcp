# Step 13 build notes

Stockroom runs the yearly sales report in Cloudflare Workflows. The report reads orders in pages from one Postgres snapshot, totals revenue in integer cents, and waits up to 24 hours for a company admin to approve publication. The short report is private to its starter, with a limit of 10,000 orders per run.

The local TypeScript checks and 15 Worker tests passed. The database check verified pagination, publication, tenant isolation, and refusal when the current approver role is no longer admin.

Cloudflare deployment and client verification are pending.
