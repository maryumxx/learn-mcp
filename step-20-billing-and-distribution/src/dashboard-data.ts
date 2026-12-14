import { z } from "zod";

export const kpiWidgetUri = "ui://stockroom/sales-kpis.html";
export const kpiOutput = z.object({
  from: z.iso.date().nullable(), to: z.iso.date().nullable(), currency: z.literal("PKR"),
  revenue: z.string().regex(/^\d+\.\d{2}$/), averageOrder: z.string().regex(/^\d+\.\d{2}$/),
  orders: z.number().int().nonnegative(), units: z.number().int().nonnegative(), customers: z.number().int().nonnegative(),
});
