# Stockroom Inventory security

| Risk | Control | Local evidence |
| --- | --- | --- |
| Wrong audience or stale membership | OAuth checks issuer, audience, expiry, and stored membership before dispatch | Worker token and role tests |
| An outside user supplies an order or company ID | The company comes from the OAuth session. Shared Postgres tables use forced RLS and matching tenant keys. | `db:test` issues queries from two tenant contexts |
| Staff submit a purchase they may not approve | Write scope and current manager role are required for purchase actions | Worker staff-role test |
| Receipt or cancellation is applied without consent | A single-use five-minute HMAC binds the user, company, tool and parameters. An atomic state transition prevents duplicate stock movements. | Worker draft confirmation and Postgres receipt retries |
| Text in supplier terms tries to direct a write | Resource and tool text is flagged as business data. Purchase writes still require named actions and the role gate. React renders business values as text. | Supplier record and write-authorization checks |
| Logs expose sensitive business values | Audit records include only the tool, verified actor, outcome, timing and status. | Source check and Worker tests |
