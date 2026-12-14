import { z } from "zod";

const stripeVersion = "2026-11-18.endive";
const testKey = z.string().regex(/^(?:sk|rk)_test_[a-zA-Z0-9]+$/);
const priceId = z.string().regex(/^price_[A-Za-z0-9]+$/);
const sessionId = z.string().regex(/^cs_test_[A-Za-z0-9]+$/);
const subscriptionId = z.string().regex(/^sub_[A-Za-z0-9]+$/);
const checkout = z.object({ id: sessionId, url: z.url(), livemode: z.literal(false) });
const price = z.object({ id: priceId, livemode: z.literal(false), active: z.literal(true), currency: z.literal("usd"),
  unit_amount: z.number().int(), recurring: z.object({ interval: z.literal("month"), interval_count: z.literal(1) }) });
const stripeEvent = z.object({ id: z.string().regex(/^evt_[A-Za-z0-9]+$/), type: z.string(), created: z.number().int().positive(),
  livemode: z.literal(false), data: z.object({ object: z.unknown() }) });
const paidSession = z.object({ id: sessionId, payment_status: z.literal("paid"), subscription: subscriptionId, mode: z.literal("subscription") });
const subscription = z.object({ id: subscriptionId, status: z.string().optional() });
const utf8 = new TextEncoder();

export async function createStripeCheckout(key: string | undefined, selectedPrice: string | undefined, expectedCents: number,
  origin: string, idempotencyKey: string, expiresAt: number) {
  const authorization = testKey.parse(key);
  const id = priceId.parse(selectedPrice);
  const headers = { Authorization: `Bearer ${authorization}`, "Stripe-Version": stripeVersion };
  const signal = AbortSignal.timeout(15_000);
  const configured = await fetch(`https://api.stripe.com/v1/prices/${id}`, { headers, signal, redirect: "error" });
  if (!configured.ok || price.parse(await configured.json()).unit_amount !== expectedCents) throw new Error("Stripe test price does not match this plan.");
  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { ...headers, "Idempotency-Key": idempotencyKey, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ mode: "subscription", success_url: `${origin}/billing?result=checkout`, cancel_url: `${origin}/billing`,
      expires_at: String(Math.floor(expiresAt / 1000)), "line_items[0][price]": id, "line_items[0][quantity]": "1" }),
  });
  if (!response.ok) throw new Error("Stripe could not create a test Checkout session.");
  const data = checkout.parse(await response.json());
  if (new URL(data.url).origin !== "https://checkout.stripe.com") throw new Error("Unexpected test Checkout location.");
  return data;
}

export async function readStripeEvent(body: string, header: string | null, secret: string | undefined, now = Date.now()) {
  if (!secret?.startsWith("whsec_") || !header || header.length > 2048) return null;
  const fields = header.split(",").map(pair => pair.trim().split("="));
  const timestamp = fields.find(([name]) => name === "t")?.[1];
  if (!timestamp || !/^\d{10,11}$/.test(timestamp) || Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300) return null;
  const key = await crypto.subtle.importKey("raw", utf8.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const content = utf8.encode(`${timestamp}.${body}`);
  const valid = await Promise.all(fields.filter(([name, value]) => name === "v1" && /^[0-9a-f]{64}$/.test(value ?? ""))
    .map(([, sig]) => crypto.subtle.verify("HMAC", key, new Uint8Array(Buffer.from(sig, "hex")), content)));
  if (!valid.includes(true)) return null;
  const parsed = stripeEvent.safeParse(JSON.parse(body));
  return parsed.success ? parsed.data : null;
}

export function billingEvent(event: NonNullable<Awaited<ReturnType<typeof readStripeEvent>>>) {
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const parsed = paidSession.safeParse(event.data.object);
    if (parsed.success) return { key: parsed.data.id, id: event.id, time: event.created, sessionId: parsed.data.id, subscriptionId: parsed.data.subscription, cancel: false };
  }
  if (event.type === "customer.subscription.deleted" || event.type === "customer.subscription.updated") {
    const parsed = subscription.safeParse(event.data.object);
    if (parsed.success && (event.type === "customer.subscription.deleted" || ["canceled", "unpaid", "incomplete_expired"].includes(parsed.data.status ?? ""))) {
      return { key: parsed.data.id, id: event.id, time: event.created, subscriptionId: parsed.data.id, cancel: true };
    }
  }
  return null;
}
