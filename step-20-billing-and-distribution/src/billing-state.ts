import { DurableObject } from "cloudflare:workers";
import type { PaidPlan } from "./billing-data";
import { tenantObjectName, type TenantEnvelope } from "./tenant";

type Usage = { month: string; used: number; reservations?: string[] };
type PendingCheckout = { userId: string; plan: PaidPlan; key: string; expiresAt: number };
const month = () => new Date().toISOString().slice(0, 7);

export class CompanyBilling extends DurableObject<Env> {
  async usage() {
    const period = month();
    const previous = await this.ctx.storage.get<Usage>("usage");
    return { month: period, used: previous?.month === period ? previous.used : 0 };
  }

  async charge(limit: number, units: number, idempotencyKey?: string) {
    return this.ctx.storage.transaction(async tx => {
      const period = month();
      const previous = await tx.get<Usage>("usage");
      const used = previous?.month === period ? previous.used : 0;
      const reservations = previous?.month === period ? previous.reservations ?? [] : [];
      if (idempotencyKey && reservations.includes(idempotencyKey)) return { month: period, used, allowed: true };
      if (used + units > limit) return { month: period, used, allowed: false };
      if (units > 0) await tx.put("usage", { month: period, used: used + units, reservations: idempotencyKey ? [...reservations, idempotencyKey] : reservations });
      return { month: period, used: used + units, allowed: true };
    });
  }

  async beginCheckout(userId: string, plan: PaidPlan) {
    return this.ctx.storage.transaction(async tx => {
      const now = Date.now();
      const previous = await tx.get<PendingCheckout>("pending-checkout");
      if (previous && previous.expiresAt > now) return previous.userId === userId && previous.plan === plan ? previous : null;
      const pending = { userId, plan, key: crypto.randomUUID(), expiresAt: now + 35 * 60_000 };
      await tx.put("pending-checkout", pending);
      return pending;
    });
  }
}

// The internal webhook directory stores only opaque Stripe IDs and a verified routing envelope.
// The scoped Postgres Checkout record remains authoritative for all plan updates.
export class StripeDirectory extends DurableObject<Env> {
  async lookup(id: string) { return this.ctx.storage.get<TenantEnvelope>(id); }

  async remember(id: string, tenant: TenantEnvelope) {
    await this.ctx.storage.transaction(async tx => {
      const existing = await tx.get<TenantEnvelope>(id);
      if (existing && existing.orgId !== tenant.orgId) throw new Error("Stripe ID already belongs to another company.");
      if (!existing) await tx.put(id, tenant);
    });
  }
}

export function companyBilling(namespace: DurableObjectNamespace<CompanyBilling>, orgId: string) {
  return namespace.getByName(tenantObjectName({ orgId }));
}

export function stripeDirectory(namespace: DurableObjectNamespace<StripeDirectory>) {
  return namespace.getByName(tenantObjectName({ orgId: "billing-service" }, "stripe-directory"));
}
