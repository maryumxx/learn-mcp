# Inventory release checklist

1. Provision separate Inventory staging and production D1 databases and shared-tier Neon databases or branches. Grant `stockroom_connector` to a dedicated runtime login and disable Hyperdrive query caching. Set OAuth and confirmation secrets per Worker.
2. Set `STOCKROOM_PUBLIC_ORIGIN`, `STOCKROOM_AUTH_D1_ID`, and `STOCKROOM_SHARED_HYPERDRIVE_ID` in each GitHub environment. Configure `CLOUDFLARE_API_TOKEN` as a secret. Use a verified custom domain for production.
3. Apply the D1 and Postgres migrations. Confirm the correct Worker environment and run the two-company checks. Enable deployment jobs with `STOCKROOM_ENABLE_INVENTORY_RELEASES`, and require review in the `inventory-production` GitHub environment.
4. Seed fictional staging fixtures and run the read-only Claude API evals with a staging token. Test the stock table, form, purchase details, KPI cards, consent and company isolation in claude.ai, Claude Desktop and ChatGPT.
5. Record the current Cloudflare Worker version before approving production. Watch OAuth errors, request latency and purchase updates. If the metrics or client checks fail, restore the previous Worker version in Cloudflare Deployments and rerun the checks. Keep database migrations compatible during the transition.
