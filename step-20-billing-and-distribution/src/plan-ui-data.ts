import { z } from "zod";

export const planName = z.enum(["free", "team", "scale"]);
export const planSummary = z.object({
  plan: planName, monthlyUnits: z.number().int().positive(), monthlyCents: z.number().int().nonnegative(),
  used: z.number().int().nonnegative(), month: z.string(), upgradeUrl: z.url(), canUpgrade: z.boolean(),
});
export const planWidgetUri = "ui://stockroom/plan.html";
