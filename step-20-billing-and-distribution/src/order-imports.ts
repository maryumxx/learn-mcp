import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { companyPlan } from "./billing-data";
import { findMembership } from "./company";
import { orderInput } from "./order-ui-data";
import { orderRejection, saveOrder } from "./order-tools";
import { failure, readOnly, success } from "./sales-tools";
import { resolveBackgroundTenant, routeTenantDatabase, tenantEnvelope, type TenantContext } from "./tenant";
import type { ForTenant, TenantTransaction } from "./tenant-db";

export const importToolName = "bulk_import_orders";
const maxBytes = 48_000;
const maxRows = 500;
const chunkSize = 50;
const header = "customer_id,sold_on,product_id,quantity";
const importIdSchema = z.uuid();
const text = new TextEncoder();
const count = z.number().int().nonnegative();
const startResult = z.object({ importId: importIdSchema, total: count });
const statusResult = z.object({
  importId: importIdSchema, total: count, done: count, failed: count, pending: count,
  state: z.enum(["processing", "finished", "refused"]),
  refusalReason: z.string().nullable(),
  failures: z.array(z.object({ row: count, reason: z.string() })),
});
const importMessage = z.strictObject({
  ...tenantEnvelope.shape, importId: importIdSchema,
  firstRow: z.number().int().min(2).max(maxRows + 1),
});
export type ImportMessage = z.infer<typeof importMessage>;

export function splitImportCsv(csv: string) {
  if (text.encode(csv).byteLength > maxBytes) return null;
  const [columns, ...lines] = csv.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
  if (columns !== header || lines.length === 0 || lines.length > maxRows) return null;
  return lines;
}

export function parseImportOrder(line: string, reference: string) {
  // The supported fields are IDs, a date and an integer. Quoting is allowed, but line breaks and commas are never valid field values.
  const fields = line.split(",").map(field => field.trim().replace(/^"([^"\r\n]*)"$/, "$1"));
  const [customerId, soldOn, productId, quantity] = fields;
  if (fields.length !== 4 || !/^\d+$/.test(quantity)) return null;
  const order = orderInput.safeParse({ customerId, soldOn, reference, items: [{ productId, quantity: Number(quantity) }] });
  return order.success ? order.data : null;
}

export async function submitImport(forTenant: ForTenant, tenant: TenantContext, csv: string, lines: string[]) {
  const requestId = crypto.randomUUID();
  const fingerprint = Buffer.from(await crypto.subtle.digest("SHA-256", text.encode(csv))).toString("hex");
  return forTenant(async db => {
    const inserted = await db.query<{ import_id: string }>(`INSERT INTO sales.imports
      (org_id, import_id, user_id, request_id, fingerprint, total) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (org_id, user_id, fingerprint) DO NOTHING RETURNING import_id`,
    [tenant.orgId, crypto.randomUUID(), tenant.userId, requestId, fingerprint, lines.length]);
    const newId = inserted.rows[0]?.import_id;
    if (newId) {
      await db.query(`INSERT INTO sales.import_rows (org_id, import_id, row_number, payload)
        SELECT $1, $2, (row.ordinality + 1)::integer, row.payload
        FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS row(payload, ordinality)`,
      [tenant.orgId, newId, JSON.stringify(lines)]);
      return { import_id: newId, request_id: requestId, total: lines.length };
    }
    const existing = await db.query<{ import_id: string; request_id: string; total: number }>(`SELECT import_id, request_id, total
      FROM sales.imports WHERE org_id = $1 AND user_id = $2 AND fingerprint = $3`, [tenant.orgId, tenant.userId, fingerprint]);
    return existing.rows[0];
  }, "write");
}

export function registerImportTools(server: McpServer, forTenant: ForTenant, tenant: TenantContext, canWrite: boolean, queue: Queue<ImportMessage>) {
  server.registerTool(importToolName, {
    title: "Import orders in the background",
    description: `Queue up to ${maxRows} one-product orders from CSV (up to ${maxBytes} bytes). Use the header ${header}. Requires a company admin with sales:write. Use the same CSV when retrying delivery.`,
    inputSchema: z.strictObject({ csv: z.string().min(1).max(maxBytes) }), outputSchema: startResult,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ csv }) => {
    if (!canWrite || tenant.role !== "admin") return failure("An admin with sales:write must start the import.");
    const lines = splitImportCsv(csv);
    if (!lines) return failure(`Use the header ${header} and provide 1 to ${maxRows} rows within ${maxBytes} bytes.`);
    try {
      const job = await submitImport(forTenant, tenant, csv, lines);
      await queue.sendBatch(Array.from({ length: Math.ceil(job.total / chunkSize) }, (_, index) => ({ body: {
        orgId: tenant.orgId, userId: tenant.userId, requestId: job.request_id,
        importId: job.import_id, firstRow: index * chunkSize + 2,
      } })));
      return success(`Queued ${job.total} rows. Check get_import_status for progress.`, startResult.parse({ importId: job.import_id, total: job.total }));
    } catch {
      return failure("Could not confirm the queue submission. Retry the same CSV to resume the same import safely.");
    }
  });

  server.registerTool("get_import_status", {
    title: "Check an order import",
    description: "Check progress and up to ten row errors for an import you started in the connected company.",
    inputSchema: z.strictObject({ importId: importIdSchema }), outputSchema: statusResult, annotations: readOnly,
  }, async ({ importId }) => {
    try {
      const status = await forTenant(async db => {
        const { rows: [job] } = await db.query<{ total: number; refusal_reason: string | null; done: number; failed: number }>(`SELECT
          i.total, i.refusal_reason, count(*) FILTER (WHERE r.status = 'done')::integer AS done,
          count(*) FILTER (WHERE r.status = 'failed')::integer AS failed
          FROM sales.imports i JOIN sales.import_rows r USING (org_id, import_id)
          WHERE i.org_id = $1 AND i.import_id = $2 AND i.user_id = $3
          GROUP BY i.total, i.refusal_reason`, [tenant.orgId, importId, tenant.userId]);
        if (!job) return null;
        const { rows: failures } = await db.query(`SELECT row_number AS row, reason FROM sales.import_rows
          WHERE org_id = $1 AND import_id = $2 AND status = 'failed' ORDER BY row_number LIMIT 10`, [tenant.orgId, importId]);
        const pending = job.total - job.done - job.failed;
        return statusResult.parse({ importId, total: job.total, done: job.done, failed: job.failed, pending, failures,
          refusalReason: job.refusal_reason, state: job.refusal_reason ? "refused" : pending > 0 ? "processing" : "finished" });
      });
      if (!status) return failure("This import could not be found. Use the ID from an import you started in this company.");
      return success(status.refusalReason ?? `${status.done} saved, ${status.failed} failed, ${status.pending} pending.`, status);
    } catch {
      return failure("Could not check the import. Try the same import ID again.");
    }
  });
}

async function finishRow(db: TenantTransaction, tenant: TenantContext, importId: string, row: number, orderId: string | null, reason: string | null) {
  await db.query(`UPDATE sales.import_rows SET status = $4, order_id = $5, reason = $6
    WHERE org_id = $1 AND import_id = $2 AND row_number = $3`,
  [tenant.orgId, importId, row, orderId ? "done" : "failed", orderId, reason]);
}

export async function processImportBatch(
  forTenant: ForTenant, tenant: TenantContext, message: ImportMessage,
  currentRole: () => Promise<"admin" | "member" | null>, exhausted: boolean, enforcePlan = false,
) {
  await forTenant(async db => {
    const { orgId, userId } = tenant;
    const { importId, firstRow } = message;
    // Serialize messages for the same job. A duplicate sees the previous committed row outcomes.
    const { rows: [job] } = await db.query<{ refusal_reason: string | null }>(`SELECT refusal_reason FROM sales.imports
      WHERE org_id = $1 AND import_id = $2 AND user_id = $3 AND request_id = $4 FOR UPDATE`,
    [orgId, importId, userId, message.requestId]);
    if (!job || job.refusal_reason) return;
    const { rows } = await db.query<{ row_number: number; payload: string }>(`SELECT row_number, payload FROM sales.import_rows
      WHERE org_id = $1 AND import_id = $2 AND row_number >= $3 AND row_number < $4 AND status = 'pending' ORDER BY row_number`,
    [orgId, importId, firstRow, firstRow + chunkSize]);
    for (const row of rows) {
      const role = await currentRole();
      if (role !== "admin") {
        const reason = role === null ? "Import stopped because the starter is no longer a company member."
          : "Import stopped because the starter is no longer a company admin.";
        await db.query(`UPDATE sales.imports SET refusal_reason = $3 WHERE org_id = $1 AND import_id = $2`, [orgId, importId, reason]);
        return;
      }
      if (enforcePlan && (await companyPlan(operation => operation(db), orgId)).plan === "free") {
        await db.query(`UPDATE sales.imports SET refusal_reason = $3 WHERE org_id = $1 AND import_id = $2`,
          [orgId, importId, "Import stopped because the company's paid plan ended."]);
        return;
      }
      const input = parseImportOrder(row.payload, `IMP-${importId}-${row.row_number}`);
      if (!input || exhausted) {
        await finishRow(db, tenant, importId, row.row_number, null, exhausted
          ? "The batch exhausted its retries. Contact the company administrator about importing this row again."
          : "Use a valid customer ID, YYYY-MM-DD date, product ID and quantity from 1 to 10000.");
        continue;
      }
      // A failed order can roll back without discarding other rows in the same delivery.
      await db.query("SAVEPOINT import_order");
      try {
        const saved = await saveOrder(operation => operation(db), tenant, input);
        await finishRow(db, tenant, importId, row.row_number, saved.order.orderId, null);
      } catch (error) {
        const reason = orderRejection(error);
        if (!reason) throw error;
        await db.query("ROLLBACK TO SAVEPOINT import_order");
        await finishRow(db, tenant, importId, row.row_number, null, reason);
      }
      await db.query("RELEASE SAVEPOINT import_order");
    }
  }, "write");
}

type ImportBindings = Parameters<typeof routeTenantDatabase>[0] & { AUTH_DB: D1Database };

export async function consumeOrderImports(batch: MessageBatch<unknown>, env: ImportBindings, local: boolean) {
  const exhausted = batch.queue.endsWith("-dlq");
  for (const delivery of batch.messages) {
    const parsed = importMessage.safeParse(delivery.body);
    if (!parsed.success) {
      if (exhausted) delivery.ack();
      else delivery.retry();
      continue;
    }
    try {
      const message = parsed.data;
      const tenant = await resolveBackgroundTenant(env.AUTH_DB, message);
      if (tenant) {
        const forTenant = routeTenantDatabase(env, tenant.context, local);
        await processImportBatch(forTenant, tenant.context, message,
          async () => (await findMembership(env.AUTH_DB, message.userId, message.orgId))?.role ?? null, exhausted, true);
      }
      delivery.ack();
    } catch {
      delivery.retry();
    }
  }
}
