# Step 11 build notes

Stockroom keeps per-user order drafts and write limits in a SQLite-backed Durable Object. The object name comes from the verified company and user. Completed orders stay in Postgres.

The local type check and all 15 Worker tests passed. The tests verified that a draft stays in the company where it was started and that a user at the write limit can still read.

Cloudflare deployment and client verification are pending.
