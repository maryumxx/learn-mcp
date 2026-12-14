# Stockroom directory submission pack

Stockroom Sales helps company staff understand sales, inspect orders, and build reports in chat. A company admin can manage members and initiate Stripe test Checkout. The first paid subscription starts outside the client. This build uses Stripe test mode.

| Review item | What to supply or verify |
| --- | --- |
| Server and authentication | Publish the approved HTTPS `/mcp` endpoint and configure OAuth. Verify sign-in, resource discovery and separate read and write permissions in both hosts. |
| Tool behavior | Check names, annotations, scope boundaries, destructive confirmations, failure messages, and reader versus admin behavior. |
| App assets | Capture an orders table, headline KPI cards, a chart, a report card, and the plan widget from a fictional company. Crop to the widget and use at least 1,000 pixels of width for Claude. Verify both themes, keyboard navigation, touch targets, and external link handling. |
| Reviewer access | Create a disposable fictional company for each directory. Provide a read-only sign-in and a separate manager login if write or billing flows need review. Share access using the directory's private review fields. |
| Public policies | Publish the reviewed privacy policy, terms and support contact at public HTTPS URLs on the production domain. |
| Release evidence | Provide a test-mode upgrade screenshot and tool screenshots without account names, real customer data, or tokens. Complete the platform's current verification fields before submitting. |

See the [Claude connector submission guide](https://claude.com/docs/connectors/building/submission) and [ChatGPT plugin submission guide](https://developers.openai.com/plugins/deploy/submission).

## Draft privacy policy

Stockroom processes the account email, company membership, item and order records used by the service, tool usage counts, and operational audit fields. The hosting and database providers process service data. The MCP host receives the data a user requests in chat. Stripe processes payment details on its own page. Stockroom stores Stripe identifiers and plan information. The operator should publish the applicable retention periods and support contact so users can request access or deletion.

## Draft terms

Stockroom is provided to authorized users of connected companies. Company administrators manage access and must be authorized to enter business data. The bootcamp build uses a Stripe sandbox and fictional review data. Production plan prices, cancellation terms, support contact, retention periods, and the legal operator's details must be completed before public launch.

## Sandbox configuration

Create monthly USD test prices of $19 and $49. Set `STRIPE_TEST_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_TEAM_PRICE`, and `STRIPE_SCALE_PRICE` for the Step 20 Worker. Subscribe the test webhook at `/stripe/webhook` to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.updated`, and `customer.subscription.deleted`. The Free, Team and Scale allowances are 100, 1,000 and 5,000 units per calendar month. These are sample plans for the bootcamp. Compare actual Worker, database and support costs before choosing public prices. [Stripe Checkout](https://docs.stripe.com/api/checkout/sessions/create)
