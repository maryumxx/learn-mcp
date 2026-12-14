import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { applyBillingChange, companyPlan, rememberCheckout } from "../../src/billing-data.ts";
import { processImportBatch, submitImport } from "../../src/order-imports.ts";
import { billingEvent, readStripeEvent } from "../../src/stripe-checkout.ts";
import type { TenantContext } from "../../src/tenant.ts";
import { withLocalPostgres } from "./local-postgres.ts";

await withLocalPostgres(async forCompany => {
  const owner: TenantContext = { orgId: "local-a", userId: "manager", role: "admin", sessionId: "fixture", tier: "shared", databaseBinding: "HYPERDRIVE" };
  const a = forCompany(owner.orgId);
  const b = forCompany("local-b");
  const session = "cs_test_FixtureCheckout";
  const subscriptionId = "sub_FixtureSubscription";
  await rememberCheckout(a, owner.orgId, owner.userId, session, "team");
  const now = Date.now();
  const time = Math.floor(now / 1000);
  const secret = "whsec_fictional_test_fixture";
  const body = JSON.stringify({ id: "evt_FixtureStarted", type: "checkout.session.completed", created: time, livemode: false,
    data: { object: { id: session, payment_status: "paid", subscription: subscriptionId, mode: "subscription", metadata: { orgId: "local-b" } } } });
  const sig = createHmac("sha256", secret).update(`${time}.${body}`).digest("hex");
  assert.equal(await readStripeEvent(body + " ", `t=${time},v1=${sig}`, secret, now), null);
  assert.equal(await readStripeEvent(body, `t=${time},v1=${sig}`, secret, now + 301_000), null);
  const verified = await readStripeEvent(body, `t=${time},v1=${sig}`, secret, now);
  assert(verified);
  const event = billingEvent(verified);
  assert(event?.sessionId);
  const change = { eventId: event.id, eventTime: event.time, sessionId: event.sessionId, subscriptionId: event.subscriptionId, cancel: false };
  assert.equal(await applyBillingChange(b, "local-b", change), false);
  assert.equal(await applyBillingChange(a, owner.orgId, change), true);
  assert.equal(await applyBillingChange(a, owner.orgId, change), false);
  assert.equal((await companyPlan(a, owner.orgId)).plan, "team");
  assert.equal((await companyPlan(b, "local-b")).plan, "free");
  const row = "C1,2026-12-08,P1,2";
  const queued = await submitImport(a, owner, `customer_id,sold_on,product_id,quantity\n${row}`, [row]);

  await applyBillingChange(a, owner.orgId, { eventId: "evt_FixtureCancelled", eventTime: time + 2, cancel: true, subscriptionId });
  await applyBillingChange(a, owner.orgId, { ...change, eventId: "evt_LateFixture", eventTime: time + 1 });
  assert.equal((await companyPlan(a, owner.orgId)).plan, "free");
  await processImportBatch(a, owner, { orgId: owner.orgId, userId: owner.userId, requestId: queued.request_id,
    importId: queued.import_id, firstRow: 2 }, async () => "admin", false, true);
  const rows = await a(db => db.query("SELECT refusal_reason FROM sales.imports WHERE import_id = $1", [queued.import_id]));
  assert.match(String(rows.rows[0].refusal_reason), /paid plan ended/);
  assert.equal((await a(db => db.query("SELECT order_id FROM sales.orders"))).rows.length, 0);
  console.log("Billing verified signature handling, company isolation, duplicates, late events, and queued work after cancellation.");
});
