# Stockroom tenant isolation

| Model | Isolation and noisy neighbours | Cost, schema changes, and recovery |
| --- | --- | --- |
| Shared tables with row-level security | Postgres enforces company boundaries on every row. Companies share compute capacity. | One deployment and migration target for the shared tier. Recovering one company requires a company-scoped export or restore. |
| Schema per company | Separate namespaces reduce accidental table overlap. Companies still share compute and database recovery. | Each schema must be provisioned and migrated. A misplaced search path or broad schema grant can cross the boundary. |
| Dedicated Neon database | A separate project separates each enterprise customer’s compute, backups, and access. Row-level security still applies. | More infrastructure and migration targets. Dedicated recovery and isolated capacity can satisfy enterprise requirements. |

Use shared tables for most companies and a dedicated Neon project for the enterprise tier. The public Worker uses separate Hyperdrive bindings with query caching disabled. The development environments use separate direct Postgres endpoints. A missing enterprise binding fails the database operation. [Neon multitenancy](https://neon.com/docs/guides/multitenancy)

## Request boundaries

- D1 contains Better Auth membership and the tenant routing table. The Worker checks the verified token’s session, company and current membership once per MCP request. An admin demotion affects the next call. A token stays tied to one company, and switching requires reconnecting.
- All sales and settings SQL goes through the tenant router and a transaction that sets `app.tenant_id` for that transaction. Tool arguments never select the tenant or name a database binding. Every organization starts in the shared tier. An operator can assign the dedicated binding to one enterprise company in the D1 routing table.
- Better Auth handles membership invitations and removal using the verified session. The invitation is a private link for the recipient. The Worker does not send email. A removed member cannot use an old token to access the company.
- Settings use `org:<orgId>:settings` and have a one-minute cache lifetime. Updates persist in Postgres and clear the cache. Sales prices and totals remain in the currency of the underlying records. Settings that enforce a limit should be read from Postgres.
- The same tenant key helper names future Durable Objects. Background work uses a tenant envelope with the company, user and request IDs. Step 07 has no company resources, prompts, or background handlers. Logs and errors omit sales data and credentials.

## Local setup

Run the Worker on port `8793`. Use `LOCAL_DATABASE_URL` and `LOCAL_ENTERPRISE_DATABASE_URL` for the two restricted development logins. The migration owner URLs go in `db/.env` as `NEON_MIGRATION_URL` and `NEON_ENTERPRISE_MIGRATION_URL`. `npm run db:migrate-all` applies the numbered migrations to both databases, and `npm test` runs the local regression suite.

## Verification

Type checking and all 10 local tests passed. The tests included invitation acceptance by the intended recipient, refusal for an outsider, member removal, immediate token denial after removal, and rejection of a company ID in tool input. With `npm run db:test-tenancy`, each Neon development database returned its own 48 fictional orders even when the query omitted its company filter. Each database rejected a settings write under the other company’s ID. Public deployment and manual client tests are deferred.
