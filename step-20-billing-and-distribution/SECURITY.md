# Stockroom security

The server protects company sales and policy data, per-user drafts and report results, OAuth sessions, and credentials for its Cloudflare bindings and Neon connections. Its main entry points are OAuth, `/mcp`, the React app resource, queues, and Workflows. A caller can be unauthenticated, a member of another company, a member with insufficient permissions, or a former member whose background job is still scheduled. Imported CSV, policies, catalog descriptions and customer names are untrusted business data.

| Priority | Risk | Control and evidence |
| --- | --- | --- |
| Critical | A token from a different resource or issuer reaches the Worker | Better Auth checks signature, issuer, audience, expiry, and the OAuth grant. The Worker checks the stored session and current membership. `test/mcp.test.ts` compares tokens for the correct and incorrect audiences. |
| Critical | A caller crosses a company boundary or retrieves another person's work | The company comes from a verified session and Postgres enforces forced RLS. Draft object names, skills cache, task handles and event cursors are tenant-scoped. The tenant tests exercise isolation and same-user cross-company access. |
| Critical | A job continues after removal or demotion | Import and event delivery check current membership immediately before writes. Workflow publication checks the current approver and starter. Local Postgres tests cover removal between import batches and approver demotion before publishing. |
| High | A destructive action runs without consent or reuses somebody else's confirmation | Destructive tools use form elicitation or a two-call fallback. HMAC binds the company, user, tool, arguments and five-minute expiry. A per-user Durable Object records used confirmations and protects concurrent retries. Confirmation tests exercise invalid and valid flows. |
| High | Untrusted text tries to steer the client into taking an action | Read tools treat customer labels, policies, and event data as evidence. React renders business values as text. Writes still require explicit tool calls, scopes and any applicable confirmation. |
| High | Malformed or excessive input uses resources or enters a query | The Worker limits MCP bodies to 64 KiB and validates schemas before dispatch. SQL uses parameters. Reads and writes have separate company-and-user limits. `test/mcp.test.ts` exercises body caps, schema checks and rate limits. |
| High | Sensitive information appears in diagnostics | Audit records use static tool names, the verified actor, timing and outcome. Arguments, headers, content and signed confirmation states stay out of the record. The Worker test checks the audit fields. |

## Secret rotation

- `CONFIRMATION_SECRET` is independent of the OAuth secret. Replace it using the Step 16 Worker secret binding. Outstanding confirmations expire immediately and can be requested again.
- Rotate `BETTER_AUTH_SECRET` together with the signing-key transition in Better Auth. Plan to issue fresh sessions and tokens, and test consent and OAuth discovery after the rotation. Signed event cursors can be reset with a null cursor.
- Replace the Neon connection credentials in the appropriate Hyperdrive connections and local development variables. Verify shared and dedicated routing with the restricted connector role before retiring the old credentials.
