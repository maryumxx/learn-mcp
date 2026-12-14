import assert from "node:assert/strict";
import type { MemberIdentity } from "../../src/company.ts";
import { eventsAfter, publishOrderEvents, recentEvents } from "../../src/events-data.ts";
import { saveOrder } from "../../src/order-tools.ts";
import { withLocalPostgres } from "./local-postgres.ts";

await withLocalPostgres(async forCompany => {
  const member: MemberIdentity = { orgId: "local-a", userId: "author", role: "member" };
  const first = forCompany(member.orgId);
  const other = forCompany("local-b");
  await first(db => db.query(`INSERT INTO sales.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold)
    VALUES ($1, 'PKR', 1, 250)`, [member.orgId]), "write");
  const before = await eventsAfter(first, member.orgId, "order.created", null, 10);
  const makeOrder = (reference: string) => saveOrder(first, member, { reference, soldOn: "2026-12-08", customerId: "C1", items: [{ productId: "P1", quantity: 2 }] });
  const saved = await makeOrder("event-fixture");
  const message = { orgId: member.orgId, userId: member.userId, requestId: crypto.randomUUID(), orderId: saved.order.orderId };
  await publishOrderEvents(first, message, async () => null);
  assert.deepEqual(await recentEvents(first, member.orgId, undefined, 10), []);
  await publishOrderEvents(first, message, async () => member);
  await publishOrderEvents(first, message, async () => member);
  const newOrders = await eventsAfter(first, member.orgId, "order.created", before.position, 10);
  assert.equal(newOrders.rows.length, 1);
  const order = newOrders.rows[0];
  assert.equal(order.event_id, `order-${saved.order.orderId}`);
  assert.deepEqual(order.payload, { orderId: saved.order.orderId, customer: "Fixture Store", total: "251.00", currency: "PKR" });
  assert.deepEqual(await recentEvents(other, member.orgId, undefined, 10), []);
  assert.equal((await eventsAfter(first, member.orgId, "order.created", newOrders.position, 10)).rows.length, 0);
  const later = await makeOrder("another-event");
  await publishOrderEvents(first, { ...message, orderId: later.order.orderId }, async () => member);
  const threshold = await recentEvents(first, member.orgId, "sales.threshold_reached", 10);
  assert.deepEqual(threshold.map(event => event.data), [{ month: "2026-12", total: "251.00", threshold: "250.00", currency: "PKR" }]);
  console.log("Sales events passed cursor paging, duplicate delivery, threshold, membership, and tenant isolation checks.");
});
