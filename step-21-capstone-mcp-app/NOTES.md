# Step 21 build notes

Stockroom Inventory is the capstone product. It tracks stock from movements, links products to supplier catalogs, and records manager-controlled purchase orders. It uses the bootcamp's Worker, MCP Apps, Better Auth and Postgres stack on separate inventory data.

## Selected extras

| Extra | Client need | Implementation and cost |
| --- | --- | --- |
| Reference resources and prompts | Staff need repeatable weekly reviews and a way to check a supplier's terms from chat. | A tenant-scoped catalog resource and a weekly review prompt use the same database and Worker. A plain catalog tool covers clients without resources. |
| Private reorder drafts | Staff collect items over several turns before a manager submits an order. | A per-company, per-user Durable Object stores the draft and expires it after 24 hours. The Worker also uses the object for rate limiting. |

## Setup and demo

1. Provision separate staging and production D1 and Neon databases. Apply D1 migrations, configure the OAuth and confirmation secrets, then run `npm run db:migrate` against the Inventory database.
2. Connect two fictional companies. With their verified organization IDs, run `npm run db:seed -- <organization-id> cedar` and `npm run db:seed -- <organization-id> maple`. Both fixtures use the same SKU and supplier IDs with different company data.
3. Start the demo with low stock and the inventory overview. Open the reorder form, add an item, and show the draft. As a manager, submit the draft, open its purchase card, then confirm receipt and check that the stock increased. Switch to the other company and compare the same SKU.
4. Use `evals/inventory.json` to evaluate tool and widget selection. The interactive demo, worksheet, client acceptance and release verification are pending.

## Local evidence

Worker and widget types passed with the already installed toolchain. The four widgets share an approximately 803 kB runtime, and all 25 prompts validated offline. Local Postgres verified forced row-level security, supplier isolation, captured prices, and retries for purchases and stock receipts. A native Workers smoke test verified draft privacy, conditional clearing and single-use confirmations. The full Worker suite, live CI, paid API evals and client acceptance remain pending.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagram and [CLIENT.md](CLIENT.md) for the pilot proposal and pricing assumptions.
