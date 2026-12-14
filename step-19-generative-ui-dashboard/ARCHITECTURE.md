# Stockroom server boundaries

- `src/tenant.ts` resolves the verified company, chooses its database binding, and constructs company-prefixed storage keys and object names. Tools use the resolved identity and keep tenant and user identifiers out of tool arguments.
- `src/tenant-db.ts` alone imports the Postgres driver, starts business transactions and sets the tenant. Query modules receive the scoped transaction. A savepoint inside a queue batch is permitted inside that transaction.
- `src/tenant.ts`, `src/index.ts` and the platform entrypoints access bindings. `src/index.ts` reads Worker secrets and supplies only the values each handler needs. Widgets run in the MCP Apps sandbox and call the server through the Apps bridge.
- Each step is self-contained. Server source and widgets cannot import another step.

The architecture check covers the statically identifiable boundaries. The Worker and Postgres tests exercise identity resolution, row-level security and isolation from the normal entry points.
