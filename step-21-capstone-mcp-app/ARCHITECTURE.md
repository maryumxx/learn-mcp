# Stockroom Inventory architecture

Use Step 21's own D1 for authentication and a new Neon project or branch for inventory. Better Auth resolves the signed-in user, company, and current membership. The company comes from the OAuth session. Staff can view company inventory and keep private drafts. Managers can create, receive, and cancel purchases when their tokens include inventory write access.

- `tenant.ts` resolves company routing and constructs tenant-owned object names. Tool inputs keep company and user IDs out of caller control.
- `tenant-db.ts` is the business connection boundary. It starts transactions and sets the tenant before query modules run. The connector role has forced row-level security and narrowly scoped table privileges.
- `index.ts` resolves Worker secrets. Tools receive the bindings or scoped functions they need. Business data is passed to the sandbox through standard MCP Apps results.
- The Inventory worker, data, tests, and widgets are separate from the Sales steps.

```mermaid
flowchart LR
    Chat[Claude or ChatGPT] --> Worker[Inventory Worker and MCP Apps]
    Worker --> Auth[D1 membership and OAuth]
    Worker --> Draft[Per-user Durable Object]
    Worker --> Tenant[Tenant transaction]
    Tenant --> DB[(Neon inventory tables)]
```
