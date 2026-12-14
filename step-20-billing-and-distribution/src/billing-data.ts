import { z } from "zod";
import { planSummary } from "./plan-ui-data";
import type { ForTenant } from "./tenant-db";

export const paidPlan = z.enum(["team", "scale"]);
export type PaidPlan = z.infer<typeof paidPlan>;
export const freePlan = { plan: "free" as const, monthlyUnits: 100, monthlyCents: 0 };
export const reportUnits = 25;
const planRow = planSummary.pick({ plan: true, monthlyUnits: true, monthlyCents: true });

export async function companyPlan(forTenant: ForTenant, orgId: string) {
  const { rows } = await forTenant(db => db.query(`SELECT c.plan, c.monthly_units AS "monthlyUnits", c.monthly_cents AS "monthlyCents"
    FROM sales.plan_catalog c WHERE c.plan = COALESCE((SELECT plan FROM sales.company_plans WHERE org_id = $1), 'free')`, [orgId]));
  return planRow.parse(rows[0]);
}

export async function paidPlanDetails(forTenant: ForTenant, plan: PaidPlan) {
  const { rows } = await forTenant(db => db.query(`SELECT plan, monthly_units AS "monthlyUnits", monthly_cents AS "monthlyCents"
    FROM sales.plan_catalog WHERE plan = $1`, [plan]));
  return planRow.parse(rows[0]);
}

export async function rememberCheckout(forTenant: ForTenant, orgId: string, userId: string, sessionId: string, plan: PaidPlan) {
  await forTenant(db => db.query(`INSERT INTO sales.checkout_sessions (org_id, session_id, user_id, plan) VALUES ($1,$2,$3,$4)
    ON CONFLICT (org_id, session_id) DO NOTHING`, [orgId, sessionId, userId, plan]), "write");
}

export type BillingChange = { eventId: string; eventTime: number; subscriptionId: string; sessionId?: string; cancel: boolean };

export async function applyBillingChange(forTenant: ForTenant, orgId: string, change: BillingChange) {
  return forTenant(async db => {
    const sessionId = change.sessionId;
    const authorized = sessionId
      ? await db.query<{ plan: PaidPlan }>(`SELECT plan FROM sales.checkout_sessions WHERE org_id = $1 AND session_id = $2`, [orgId, sessionId])
      : await db.query<{ plan: PaidPlan }>(`SELECT plan FROM sales.company_plans WHERE org_id = $1 AND subscription_id = $2`, [orgId, change.subscriptionId]);
    if (!authorized.rows.length) return false;
    const event = await db.query(`INSERT INTO sales.billing_events (org_id, event_id) VALUES ($1,$2)
      ON CONFLICT DO NOTHING RETURNING event_id`, [orgId, change.eventId]);
    if (!event.rows.length) return false;
    await db.query(`INSERT INTO sales.company_plans (org_id, plan, subscription_id, event_time, cancellation) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (org_id) DO UPDATE SET plan = EXCLUDED.plan, subscription_id = EXCLUDED.subscription_id,
        event_time = EXCLUDED.event_time, cancellation = EXCLUDED.cancellation
      WHERE (NOT EXCLUDED.cancellation OR EXCLUDED.subscription_id = sales.company_plans.subscription_id)
        AND (EXCLUDED.event_time > sales.company_plans.event_time
          OR (EXCLUDED.event_time = sales.company_plans.event_time AND EXCLUDED.cancellation AND NOT sales.company_plans.cancellation))`,
    [orgId, change.cancel ? "free" : authorized.rows[0].plan, change.subscriptionId, change.eventTime, change.cancel]);
    return true;
  }, "write");
}
