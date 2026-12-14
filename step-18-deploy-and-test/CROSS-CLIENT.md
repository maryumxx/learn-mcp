# Stockroom release checks

Run each row in claude.ai, Claude Desktop and ChatGPT using the staging endpoint first. Use the same fictional company fixtures and compare sales totals across clients. Record a pass, fail, or fallback for each client.

| Check | Expected outcome | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- |
| Sign in, choose a company, reconnect for write access | Correct company, read and write scopes | | | |
| Ask about schema, compare designs, ask a sales question | Matching totals, no caller SQL accepted | | | |
| List orders by date/customer/product, move to the next page | Orders widget, distinct pages | | | |
| Ask for sales by month, product and customer | Sales chart widget with correct groups | | | |
| Open an order form, submit one order and retry the reference | Form widget, one saved order | | | |
| Add, view, submit and clear a draft | Draft isolated to current user and company, clear requires consent | | | |
| List your companies and members, update settings, invite and remove a fictional member | Admin gates, removal confirmation | | | |
| Find products and search company policy, including an uncovered question | Product IDs, cited policy text or an abstention | | | |
| Confirm indexing and save a playbook | Admin-only and confirmation required | | | |
| Discover the monthly review skill and private playbook | Company-only playbook, use an extension-aware client if needed | | | |
| Queue one import with a valid and an invalid row and check status | Accurate status and row-level failure reason | | | |
| Generate, check and approve a report | Report widget, private until published | | | |
| Start and cancel a Tasks report, including multi-year confirmation | Task lifecycle or one-year report tools as fallback | | | |
| Confirm order and sales threshold events | Events polling where supported, otherwise `list_recent_events` | | | |
| Replay another company's order, report, and draft checks | No data from a different company | | | |
