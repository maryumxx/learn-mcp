import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { orderInput, recordId } from "./order-ui-data";
import { tenantObjectName, type TenantContext } from "./tenant";

const minute = 60_000;
const draftLifetime = 24 * 60 * minute;
const lockLifetime = 2 * minute;
const draftKey = "draft";
const rateKey = "write-times";
const readRateKey = "read-times";
const confirmationsKey = "used-confirmations";

export const draftShape = z.object({
  customerId: recordId.optional(), soldOn: z.iso.date().optional(), reference: recordId, items: orderInput.shape.items.max(30).or(z.tuple([])),
});
export const draftPatch = z.strictObject({
  customerId: recordId.optional(), soldOn: z.iso.date().optional(), reference: recordId.optional(), items: orderInput.shape.items.optional(),
}).refine(patch => Object.values(patch).some(value => value !== undefined), "Provide at least one detail or item to add.");

type Draft = z.infer<typeof draftShape>;
type Patch = z.infer<typeof draftPatch>;
type DraftState = { draft: Draft; expiresAt: number; lock?: { id: string; expiresAt: number } };

function mergeDraft(current: Draft, patch: Patch): Draft | null {
  const quantities = new Map(current.items.map(item => [item.productId, item.quantity]));
  for (const { productId, quantity } of patch.items ?? []) {
    quantities.set(productId, (quantities.get(productId) ?? 0) + quantity);
  }
  const items = [...quantities].map(([productId, quantity]) => ({ productId, quantity }));
  if (items.length > 30 || items.some(item => item.quantity > 10_000)) return null;
  return { ...current, ...patch, items };
}

export class UserState extends DurableObject<Env> {
  async claimConfirmation(nonce: string, expiresAt: number) {
    return this.ctx.storage.transaction(async txn => {
      const now = Date.now();
      const used = (await txn.get<[string, number][]>(confirmationsKey) ?? []).filter(([, expiry]) => expiry > now);
      if (expiresAt <= now || used.some(([previous]) => previous === nonce)) return false;
      await txn.put(confirmationsKey, [...used, [nonce, expiresAt]]);
      return true;
    });
  }

  async recordEventPoll(name: string, position: string, thresholdEventId?: string) {
    await this.ctx.storage.transaction(async txn => {
      const key = `event-subscription:${name}`;
      const previous = await txn.get<{ position: string; lastThreshold?: string }>(key);
      const forward = !previous || BigInt(position) >= BigInt(previous.position);
      await txn.put(key, {
        position: forward ? position : previous.position,
        lastThreshold: (forward ? thresholdEventId : undefined) ?? previous?.lastThreshold,
        expiresAt: Date.now() + draftLifetime,
      });
    });
  }

  private async recordRate(key: string, limit: number) {
    return this.ctx.storage.transaction(async txn => {
      const now = Date.now();
      const recent = (await txn.get<number[]>(key) ?? []).filter(time => time > now - minute);
      if (recent.length >= limit) return { allowed: false as const, retryAfter: Math.max(1, Math.ceil((recent[0] + minute - now) / 1000)) };
      await txn.put(key, [...recent, now]);
      return { allowed: true as const };
    });
  }

  async recordWrite() { return this.recordRate(rateKey, 20); }

  async recordRead() { return this.recordRate(readRateKey, 120); }

  async viewDraft() {
    const state = await this.ctx.storage.get<DraftState>(draftKey);
    return state && state.expiresAt > Date.now() ? state.draft : null;
  }

  async addToDraft(patch: Patch) {
    return this.ctx.storage.transaction(async txn => {
      const now = Date.now();
      const prior = await txn.get<DraftState>(draftKey);
      if (prior?.lock && prior.lock.expiresAt > now) return { error: "Wait for the current draft submission to finish." } as const;
      const original = prior && prior.expiresAt > now ? prior.draft : { reference: `DRAFT-${crypto.randomUUID()}`, items: [] };
      const draft = mergeDraft(original, patch);
      if (!draft) return { error: "Use at most 30 products and 10,000 units of each product." } as const;
      const expiresAt = now + draftLifetime;
      await txn.put(draftKey, { draft, expiresAt });
      await txn.setAlarm(expiresAt);
      return { draft } as const;
    });
  }

  async clearDraft(expected: Draft | null) {
    return this.ctx.storage.transaction(async txn => {
      const state = await txn.get<DraftState>(draftKey);
      const current = state && state.expiresAt > Date.now() ? state.draft : null;
      if (JSON.stringify(current) !== JSON.stringify(expected)) return false;
      if (state?.lock && state.lock.expiresAt > Date.now()) return false;
      await txn.delete(draftKey);
      await txn.deleteAlarm();
      return true;
    });
  }

  async startSubmission() {
    return this.ctx.storage.transaction(async txn => {
      const now = Date.now();
      const state = await txn.get<DraftState>(draftKey);
      if (state?.lock && state.lock.expiresAt > now) return { error: "This draft is already being submitted." } as const;
      if (!state || state.expiresAt <= now) return { error: "Add items to a draft before submitting it." } as const;
      const order = orderInput.safeParse(state.draft);
      if (!order.success) return { error: "Set a customer ID, sale date, and at least one item before submitting." } as const;
      const lock = { id: crypto.randomUUID(), expiresAt: now + lockLifetime };
      await txn.put(draftKey, { ...state, lock });
      return { order: order.data, lockId: lock.id } as const;
    });
  }

  async finishSubmission(lockId: string, saved: boolean) {
    await this.ctx.storage.transaction(async txn => {
      const state = await txn.get<DraftState>(draftKey);
      if (state?.lock?.id !== lockId) return;
      if (saved) {
        await txn.delete(draftKey);
        await txn.deleteAlarm();
      } else {
        await txn.put(draftKey, { draft: state.draft, expiresAt: state.expiresAt });
      }
    });
  }

  async alarm() {
    await this.ctx.storage.transaction(async txn => {
      const state = await txn.get<DraftState>(draftKey);
      if (!state) return;
      const deadline = Math.max(state.expiresAt, state.lock?.expiresAt ?? 0);
      if (deadline > Date.now()) await txn.setAlarm(deadline);
      else await txn.delete(draftKey);
    });
  }
}

export function userState(namespace: DurableObjectNamespace<UserState>, tenant: Pick<TenantContext, "orgId" | "userId">) {
  return namespace.getByName(tenantObjectName(tenant, "user", tenant.userId));
}
