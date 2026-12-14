import { DurableObject } from "cloudflare:workers";
import type { z } from "zod";
import type { draftOutput, draftPatch } from "./inventory-ui-data";
import { tenantObjectName, type TenantContext } from "./tenant";

type Draft = NonNullable<z.infer<typeof draftOutput>["draft"]>;
type Change = z.infer<typeof draftPatch>;
type StoredDraft = { draft: Draft; expires: number };
const lifespan = 24 * 60 * 60_000;

export class UserState extends DurableObject<Env> {
  async claimConfirmation(nonce: string, expires: number) {
    return this.ctx.storage.transaction(async tx => {
      const now = Date.now();
      const used = (await tx.get<[string, number][]>("confirmations") ?? []).filter(([, until]) => until > now);
      if (expires <= now || used.some(([id]) => id === nonce)) return false;
      await tx.put("confirmations", [...used, [nonce, expires]]);
      return true;
    });
  }

  async recordCall(writing: boolean) {
    const key = writing ? "writes" : "reads";
    return this.ctx.storage.transaction(async tx => {
      const now = Date.now();
      const recent = (await tx.get<number[]>(key) ?? []).filter(time => time > now - 60_000);
      if (recent.length >= (writing ? 20 : 120)) return { allowed: false, retryAfter: Math.max(1, Math.ceil((recent[0] + 60_000 - now) / 1000)) };
      await tx.put(key, [...recent, now]);
      return { allowed: true, retryAfter: 0 };
    });
  }

  async viewDraft() {
    const saved = await this.ctx.storage.get<StoredDraft>("draft");
    return saved && saved.expires > Date.now() ? saved.draft : null;
  }

  async saveDraft(change: Change) {
    return this.ctx.storage.transaction(async tx => {
      const saved = await tx.get<StoredDraft>("draft");
      const now = Date.now();
      const prior: Draft = saved && saved.expires > now ? saved.draft : { reference: `DRAFT-${crypto.randomUUID()}`, items: [] };
      const lines = new Map(prior.items.map(item => [item.sku, item.quantity]));
      for (const item of change.items ?? []) lines.set(item.sku, item.quantity);
      if (lines.size > 20) return null;
      const draft = { ...prior, supplierId: change.supplierId ?? prior.supplierId, items: [...lines].map(([sku, quantity]) => ({ sku, quantity })) };
      await tx.put("draft", { draft, expires: now + lifespan });
      await tx.setAlarm(now + lifespan);
      return draft;
    });
  }

  async clearDraft(expected: Draft | null) {
    return this.ctx.storage.transaction(async tx => {
      const prior = await tx.get<StoredDraft>("draft");
      const current = prior && prior.expires > Date.now() ? prior.draft : null;
      if (JSON.stringify(current) !== JSON.stringify(expected)) return false;
      await tx.delete("draft");
      await tx.deleteAlarm();
      return true;
    });
  }

  async alarm() {
    await this.ctx.storage.transaction(async tx => {
      const prior = await tx.get<StoredDraft>("draft");
      if (!prior) return;
      if (prior.expires > Date.now()) await tx.setAlarm(prior.expires);
      else await tx.delete("draft");
    });
  }
}

export function userState(namespace: DurableObjectNamespace<UserState>, tenant: TenantContext) {
  return namespace.getByName(tenantObjectName(tenant, "user", tenant.userId));
}
