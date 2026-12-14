import { z } from "zod";

export const reportYear = z.number().int().min(2000).max(2100);
export const reportId = z.uuid();
export const reportState = z.enum(["queued", "size_confirmation", "reading", "waiting", "published", "refused", "expired", "failed", "cancelled"]);
const reportGroup = z.object({ key: z.string(), units: z.number().int().nonnegative(), revenue: z.string() });
export const reportSummary = z.object({
  year: reportYear, currency: z.literal("PKR"), orders: z.number().int().nonnegative(), units: z.number().int().nonnegative(),
  throughYear: reportYear.optional(), revenue: z.string(), months: z.array(reportGroup).max(36), products: z.array(reportGroup).max(10), customers: z.array(reportGroup).max(10),
});
export const statusOutput = z.object({
  runId: reportId, year: reportYear, state: reportState, reason: z.string().nullable(), report: reportSummary.nullable(),
});
