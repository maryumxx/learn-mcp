# Step 20 build notes

Stockroom has Free, Team and Scale test plans, company-level usage limits, and a plan widget. A company admin can open external Stripe test Checkout for a first paid subscription. Signed Stripe test events resolve the company from the stored Checkout record. Reports use 25 monthly units after confirmation, and queued imports stop at their next check after a paid plan ends.

Worker and browser types and the widget build passed with already installed tools. Local Postgres verified webhook signature handling, company isolation, duplicate and late events, and paid-plan cancellation during queued work. A native Workers smoke test verified the limit under 20 concurrent calls and idempotent report reservations.

A live Stripe test purchase, the full Worker suite, directory assets and interactive client checks are pending. See [DISTRIBUTION.md](DISTRIBUTION.md) for the submission pack.
