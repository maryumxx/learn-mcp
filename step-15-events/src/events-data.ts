import { z } from "zod";
import type { MemberIdentity } from "./company";
import { recordId } from "./order-ui-data";
import { tenantEnvelope } from "./tenant";
import type { ForTenant, TenantTransaction } from "./tenant-db";

export const eventName = z.enum(["order.created", "sales.threshold_reached"]);
export type EventName = z.infer<typeof eventName>;
const money = z.string().regex(/^\d{1,20}\.\d{2}$/);
const orderCreated = z.strictObject({ orderId: recordId, total: money, customer: z.string().min(1).max(120), currency: z.literal("PKR") });
const thresholdReached = z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), total: money, threshold: money, currency: z.literal("PKR") });
export const eventPayloads = { "order.created": orderCreated, "sales.threshold_reached": thresholdReached } as const;
const baseOccurrence = { eventId: z.string().max(100), timestamp: z.iso.datetime() };
export const occurrence = z.discriminatedUnion("name", [
  z.object({ ...baseOccurrence, name: z.literal("order.created"), data: orderCreated }),
  z.object({ ...baseOccurrence, name: z.literal("sales.threshold_reached"), data: thresholdReached }),
]);
export const orderEventMessage = z.strictObject({ ...tenantEnvelope.shape, orderId: recordId });
export type OrderEventMessage = z.infer<typeof orderEventMessage>;

type StoredEvent = { position: string; event_id: string; name: EventName; payload: unknown; timestamp: string };
const eventColumns = `position::text, event_id, name, payload, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS timestamp`;

export function parseOccurrence(row: StoredEvent) {
  return occurrence.parse({ eventId: row.event_id, name: row.name, timestamp: row.timestamp, data: row.payload });
}

async function storeEvent(db: TenantTransaction, orgId: string, name: EventName, eventId: string, payload: unknown) {
  await db.query(`INSERT INTO sales.events (org_id, position, event_id, name, payload)
    SELECT $1, COALESCE(max(position), 0) + 1, $2, $3, $4 FROM sales.events WHERE org_id = $1
    ON CONFLICT (org_id, event_id) DO NOTHING`, [orgId, eventId, name, JSON.stringify(payload)]);
}

export async function publishOrderEvents(forTenant: ForTenant, message: OrderEventMessage, currentMembership: () => Promise<MemberIdentity | null>) {
  const { orgId, orderId, userId } = message;
  return forTenant(async db => {
    // Serialize the per-company sequence so polls cannot miss a lower position that commits late.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 1315))", [orgId]);
    const id = `order-${orderId}`;
    const sent = await db.query(`SELECT event_id FROM sales.events WHERE org_id = $1 AND event_id = $2`, [orgId, id]);
    if (sent.rows.length) return;
    const { rows: [order] } = await db.query<{ customer: string; month: string; amount: string }>(`SELECT left(c.name, 120) AS customer,
      to_char(o.sold_on, 'YYYY-MM') AS month, round(sum(i.unit_price * i.quantity), 2)::text AS amount
      FROM sales.orders o JOIN sales.customers c USING (org_id, customer_id)
      JOIN sales.order_items i USING (org_id, order_id)
      WHERE o.org_id = $1 AND o.order_id = $2 AND o.created_by = $3 GROUP BY c.name, o.sold_on`, [orgId, orderId, userId]);
    if (!order || !await currentMembership()) return;
    await storeEvent(db, orgId, "order.created", id, orderCreated.parse({ orderId, customer: order.customer, total: order.amount, currency: "PKR" }));
    const { rows: [target] } = await db.query<{ total: string; threshold: string }>(`SELECT round(sum(i.unit_price * i.quantity), 2)::text AS total,
      s.sales_threshold::numeric(14,2)::text AS threshold
      FROM sales.orders o JOIN sales.order_items i USING (org_id, order_id)
      JOIN sales.company_settings s USING (org_id)
      WHERE o.org_id = $1 AND s.sales_threshold > 0 AND o.sold_on >= ($2 || '-01')::date
        AND o.sold_on < ($2 || '-01')::date + INTERVAL '1 month'
      GROUP BY s.sales_threshold HAVING sum(i.unit_price * i.quantity) >= s.sales_threshold`, [orgId, order.month]);
    if (target && await currentMembership()) {
      await storeEvent(db, orgId, "sales.threshold_reached", `threshold-${order.month}`, thresholdReached.parse({ month: order.month, ...target, currency: "PKR" }));
    }
  }, "write");
}

export async function recentEvents(forTenant: ForTenant, orgId: string, name: EventName | undefined, limit: number) {
  const { rows } = await forTenant(db => db.query<StoredEvent>(`SELECT ${eventColumns} FROM sales.events
    WHERE org_id = $1 AND ($2::text IS NULL OR name = $2) ORDER BY position DESC LIMIT $3`, [orgId, name ?? null, limit]));
  return rows.map(parseOccurrence);
}

export async function eventsAfter(forTenant: ForTenant, orgId: string, name: EventName, after: string | null, limit: number, maxAgeMs?: number) {
  return forTenant(async db => {
    if (after === null) {
      const { rows: [latest] } = await db.query<{ cursor: string }>(`SELECT coalesce(max(position), 0)::text AS cursor FROM sales.events
        WHERE org_id = $1 AND name = $2`, [orgId, name]);
      return { rows: [], truncated: false, position: latest.cursor, hasMore: false };
    }
    const { rows } = await db.query<StoredEvent & { too_old: boolean }>(`SELECT ${eventColumns},
      ($5::bigint IS NOT NULL AND occurred_at < now() - ($5 * interval '1 millisecond')) AS too_old
      FROM sales.events WHERE org_id = $1 AND name = $2 AND position > $3::bigint ORDER BY position LIMIT $4`,
    [orgId, name, after, limit + 1, maxAgeMs ?? null]);
    const page = rows.slice(0, limit);
    return { rows: page.filter(row => !row.too_old), truncated: page.some(row => row.too_old), position: page.at(-1)?.position ?? after, hasMore: rows.length > limit };
  });
}
