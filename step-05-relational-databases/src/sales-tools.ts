import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { flatAnomalies, flatRevenueByCity, questions, questionSql, schemaSql } from "./sales-queries";

export type SalesQuery = (statement: string, parameters: (string | number | null)[]) => Promise<unknown[]>;

const dates = {
  from: z.iso.date().optional().describe("Earliest order date to include, in YYYY-MM-DD format."),
  to: z.iso.date().optional().describe("Latest order date to include, in YYYY-MM-DD format."),
};
const period = z.strictObject(dates);
const businessQuestion = z.enum(questions);
const businessInput = z.strictObject({
  ...dates,
  question: businessQuestion,
  limit: z.number().int().min(1).max(25).optional().describe("Maximum number of rows. Defaults to 12."),
});
const table = z.object({
  name: z.string(),
  records: z.number().int().nonnegative(),
  columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
  keys: z.array(z.string()),
});
const schemaOutput = z.object({ tables: z.array(table) });
const salesRow = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
const businessOutput = z.object({ question: businessQuestion, currency: z.literal("PKR"), rows: z.array(salesRow) });
const cityRevenue = z.object({ city: z.string(), revenue: z.string() });
const anomalies = z.object({
  bundledRows: z.number().int().nonnegative(),
  conflictingCities: z.array(z.object({ customer_id: z.string(), cities: z.array(z.string()) })),
});
const comparisonOutput = z.object({
  currency: z.literal("PKR"),
  flat: z.array(cityRevenue),
  normalized: z.array(cityRevenue),
  anomalies,
});
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

function success<T extends Record<string, unknown>>(summary: string, data: T) {
  return {
    structuredContent: data,
    content: [{ type: "text" as const, text: `${summary}\n${JSON.stringify(data)}` }],
  };
}

function failure(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}

export function registerSalesTools(server: McpServer, query: SalesQuery, orgId: string) {
  server.registerTool("describe_schema", {
    title: "Describe the sales database",
    description: "Explain the tables, columns and keys in the sales database. Row counts are for the signed-in company.",
    inputSchema: z.strictObject({}),
    outputSchema: schemaOutput,
    annotations: readOnly,
  }, async () => {
    try {
      const data = schemaOutput.parse({ tables: await query(schemaSql, [orgId]) });
      return success(`Found ${data.tables.length} sales tables.`, data);
    } catch {
      return failure("Could not read the sales schema. Ask the Worker owner to check the database connection and migrations.");
    }
  });

  server.registerTool("answer_business_question", {
    title: "Answer a sales question",
    description: "Get monthly revenue, best products or customers, city or category revenue, order counts, average order value, units by product, top orders, or a revenue summary for the signed-in company. Sales amounts use PKR.",
    inputSchema: businessInput,
    outputSchema: businessOutput,
    annotations: readOnly,
  }, async ({ question, from, to, limit = 12 }) => {
    if (from && to && from > to) return failure("The start date must be on or before the end date.");
    try {
      const rows = await query(questionSql[question], [orgId, from ?? null, to ?? null, limit]);
      const data = businessOutput.parse({ question, rows, currency: "PKR" });
      return success(`Returned ${data.rows.length} rows for ${question}.`, data);
    } catch {
      return failure("Could not answer the sales question. Try again or ask the Worker owner to check the database.");
    }
  });

  server.registerTool("compare_designs", {
    title: "Compare spreadsheet and normalized sales totals",
    description: "Compare revenue by city for the signed-in company. Use this to explain conflicting customer cities or product bundles in the source spreadsheet.",
    inputSchema: period,
    outputSchema: comparisonOutput,
    annotations: readOnly,
  }, async ({ from, to }) => {
    if (from && to && from > to) return failure("The start date must be on or before the end date.");
    const range = [orgId, from ?? null, to ?? null];
    try {
      const [flat, normalized, [quality]] = await Promise.all([
        query(flatRevenueByCity, [...range, 25]),
        query(questionSql.revenue_by_city, [...range, 25]),
        query(flatAnomalies, range),
      ]);
      const data = comparisonOutput.parse({ currency: "PKR", flat, normalized, anomalies: quality });
      return success("Compared city revenue using spreadsheet cities and the normalized customer city.", data);
    } catch {
      return failure("Could not compare the sales designs. Try again or ask the Worker owner to check the database.");
    }
  });
}
