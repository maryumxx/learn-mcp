import { inputRequired, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { applyBillingChange, companyPlan, freePlan, paidPlan, paidPlanDetails, rememberCheckout } from "./billing-data";
import { companyBilling, stripeDirectory, type CompanyBilling, type StripeDirectory } from "./billing-state";
import { findMembership } from "./company";
import { planSummary, planWidgetUri } from "./plan-ui-data";
import { failure, readOnly, success } from "./sales-tools";
import { billingEvent, createStripeCheckout, readStripeEvent } from "./stripe-checkout";
import { resolveBackgroundTenant, routeTenantDatabase, type TenantContext } from "./tenant";
import type { ForTenant } from "./tenant-db";

export const planTool = "get_my_plan";
export const upgradeTool = "open_plan_checkout";
type StripeConfig = { key?: string; teamPrice?: string; scalePrice?: string };
const urlClient = z.looseObject({
  "io.modelcontextprotocol/protocolVersion": z.literal("2026-07-28"),
  "io.modelcontextprotocol/clientCapabilities": z.looseObject({ elicitation: z.looseObject({ url: z.object({}) }) }),
});

export function planAccess(forTenant: ForTenant, tenant: TenantContext, meter: DurableObjectStub<CompanyBilling>, fixture: boolean) {
  return {
    plan: () => fixture ? Promise.resolve(freePlan) : companyPlan(forTenant, tenant.orgId),
    usage: () => meter.usage(),
    charge: (limit: number, units: number, idempotencyKey?: string) => meter.charge(limit, units, idempotencyKey),
  };
}

export function billingDenied(origin: string, reason: string) {
  return Response.json({ error: "plan_limit", message: reason, upgradeUrl: `${origin}/billing` }, {
    status: 429, headers: { "Cache-Control": "no-store" },
  });
}

export function registerBillingTools(server: McpServer, billing: ReturnType<typeof planAccess>, forTenant: ForTenant, tenant: TenantContext,
  canWrite: boolean, authDb: D1Database, origin: string, meter: DurableObjectStub<CompanyBilling>, directory: DurableObjectStub<StripeDirectory>, stripe: StripeConfig) {
  server.registerTool(planTool, {
    title: "Show your company's plan and usage", description: "Show this month's company plan, usage allowance, and the read-only billing card.",
    inputSchema: z.strictObject({}), outputSchema: planSummary, annotations: readOnly, _meta: { ui: { resourceUri: planWidgetUri } },
  }, async () => {
    try {
      const [plan, usage] = await Promise.all([billing.plan(), billing.usage()]);
      return success(`${plan.plan}: ${usage.used} of ${plan.monthlyUnits} units used.`, planSummary.parse({ ...plan, ...usage,
        upgradeUrl: `${origin}/billing`, canUpgrade: tenant.role === "admin" && plan.plan === "free" }));
    } catch { return failure("Could not read the plan. Try again."); }
  });

  server.registerTool(upgradeTool, {
    title: "Open Stripe test Checkout", description: "Open external Stripe Checkout for the company's first paid test plan. Only an admin can request this. Payment and card details stay at Stripe.",
    inputSchema: z.strictObject({ plan: paidPlan }), outputSchema: z.object({ checkoutUrl: z.url(), pending: z.literal(true) }).or(z.object({ pending: z.literal(false) })),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async ({ plan }, ctx: ServerContext) => {
    if (!canWrite || tenant.role !== "admin") return failure("A company admin with sales:write must start the test checkout.");
    if (ctx.mcpReq.inputResponses) return success("Use get_my_plan to check when the verified Stripe event updates the plan.", { pending: false as const });
    try {
      if ((await billing.plan()).plan !== "free") return failure("This company already has a paid test plan. Manage it in the Stripe test dashboard.");
      const terms = await paidPlanDetails(forTenant, plan);
      const pending = await meter.beginCheckout(tenant.userId, plan);
      if (!pending) return failure("There is already a test checkout open for this company. Use it or wait for it to expire.");
      if ((await findMembership(authDb, tenant.userId, tenant.orgId))?.role !== "admin") return failure("Only a current company admin may start test checkout.");
      const session = await createStripeCheckout(stripe.key, plan === "team" ? stripe.teamPrice : stripe.scalePrice, terms.monthlyCents, origin, pending.key, pending.expiresAt);
      await rememberCheckout(forTenant, tenant.orgId, tenant.userId, session.id, plan);
      await directory.remember(session.id, { orgId: tenant.orgId, userId: tenant.userId, requestId: pending.key });
      const message = `Open Stripe test Checkout for the ${plan} plan at USD ${(terms.monthlyCents / 100).toFixed(2)} per month.`;
      if (urlClient.safeParse(ctx.mcpReq.envelope).success) {
        return inputRequired({ inputRequests: { checkout: inputRequired.elicitUrl({ message, url: session.url }) } });
      }
      return success(message, { checkoutUrl: session.url, pending: true as const });
    } catch { return failure("Could not prepare test checkout. Ask the Worker owner to check the test prices and connection."); }
  });
}

type BillingBindings = Parameters<typeof routeTenantDatabase>[0] & {
  AUTH_DB: D1Database; COMPANY_BILLING: DurableObjectNamespace<CompanyBilling>; STRIPE_DIRECTORY: DurableObjectNamespace<StripeDirectory>;
};

export async function handleStripeWebhook(request: Request, env: BillingBindings, webhookSecret: string | undefined, local: boolean) {
  const verified = await readStripeEvent(await request.text(), request.headers.get("Stripe-Signature"), webhookSecret).catch(() => null);
  if (!verified) return new Response("Invalid Stripe test event", { status: 400 });
  const change = billingEvent(verified);
  if (!change) return new Response("Ignored");
  const directory = stripeDirectory(env.STRIPE_DIRECTORY);
  try {
    const route = await directory.lookup(change.key);
    if (!route) return new Response("No matching Checkout or subscription", { status: 409 });
    const tenant = await resolveBackgroundTenant(env.AUTH_DB, route);
    if (!tenant) return new Response("Company unavailable", { status: 503 });
    await applyBillingChange(routeTenantDatabase(env, tenant.context, local), route.orgId, {
      eventId: change.id, eventTime: change.time, subscriptionId: change.subscriptionId, sessionId: change.sessionId, cancel: change.cancel,
    });
    if (change.sessionId) await directory.remember(change.subscriptionId, route);
    return new Response("Recorded");
  } catch { return new Response("Billing state unavailable", { status: 503 }); }
}

export function billingForRequest(env: BillingBindings, tenant: TenantContext, local: boolean, fixture: boolean) {
  const db = routeTenantDatabase(env, tenant, local);
  return planAccess(db, tenant, companyBilling(env.COMPANY_BILLING, tenant.orgId), fixture);
}
