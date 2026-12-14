import { expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { companyBilling } from "../../src/billing-state";

it("allows only the remaining five units in a company during twenty concurrent attempts", async () => {
  const a = companyBilling(env.COMPANY_BILLING, `billing-a-${crypto.randomUUID()}`);
  const b = companyBilling(env.COMPANY_BILLING, `billing-b-${crypto.randomUUID()}`);
  const results = await Promise.all(Array.from({ length: 20 }, () => a.charge(5, 1)));
  expect(results.filter(result => result.allowed)).toHaveLength(5);
  expect(await a.usage()).toMatchObject({ used: 5 });
  expect(await b.usage()).toMatchObject({ used: 0 });
  expect(await b.charge(25, 25, "report")).toMatchObject({ allowed: true, used: 25 });
  expect(await b.charge(25, 25, "report")).toMatchObject({ allowed: true, used: 25 });
}, 30_000);
