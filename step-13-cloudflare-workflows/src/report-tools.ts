import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { MemberIdentity } from "./company";
import { createReportRecord, reportApproval, reportId, reportReference, reportState, reportSummary, reportYear, type ReportRun, type ReportState } from "./report-data";
import { failure, readOnly, success } from "./sales-tools";
import type { ForTenant } from "./tenant-db";

export const startReportTool = "start_sales_report";
export const approveReportTool = "approve_report";
const reportInput = z.strictObject({ year: reportYear, reference: reportReference.optional().describe("Reuse the same reference to retry, or supply a new reference for a fresh report for the same year.") });
const statusInput = z.strictObject({ runId: reportId });
const startOutput = z.object({ runId: reportId });
const approvalOutput = z.object({ runId: reportId, submitted: z.boolean() });
const statusOutput = z.object({
  runId: reportId, year: reportYear, state: reportState, reason: z.string().nullable(), report: reportSummary.nullable(),
});
const writesReport = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export async function queueReport(workflow: Workflow<ReportRun>, forTenant: ForTenant, tenant: MemberIdentity, year: number, reference: string) {
  const runId = await createReportRecord(forTenant, tenant, year, reference);
  try {
    await workflow.create({ id: runId, params: { orgId: tenant.orgId, userId: tenant.userId, requestId: runId, year } });
  } catch (createError) {
    // Creating with the same ID is safe when a previous request reached Workflows before losing its reply.
    const existing = await workflow.get(runId).then(run => run.status()).catch(() => null);
    if (!existing || existing.status === "unknown") throw createError;
  }
  return runId;
}

export async function readReport(forTenant: ForTenant, tenant: MemberIdentity, runId: string) {
  return forTenant(async db => {
    const { rows: [report] } = await db.query<{ report_year: number; state: ReportState; reason: string | null; summary: unknown }>(`SELECT
      report_year, state, reason, CASE WHEN state = 'published' THEN summary END AS summary
      FROM sales.reports WHERE org_id = $1 AND user_id = $2 AND run_id = $3`, [tenant.orgId, tenant.userId, runId]);
    return report;
  });
}

export function registerReportTools(server: McpServer, workflow: Workflow<ReportRun>, forTenant: ForTenant, tenant: MemberIdentity, canWrite: boolean) {
  server.registerTool(startReportTool, {
    title: "Start a yearly sales report",
    description: "Run a report for one calendar year in the background and return a run ID. Results are private to the starter and require approval from a company admin.",
    inputSchema: reportInput, outputSchema: startOutput, annotations: writesReport,
  }, async ({ year, reference = `annual-${year}` }) => {
    if (!canWrite) return failure("Reconnect with sales:write to start a report.");
    try {
      const runId = await queueReport(workflow, forTenant, tenant, year, reference);
      return success("Sales report requested. Use get_report_status to check progress.", startOutput.parse({ runId }));
    } catch {
      return failure("Could not confirm the report started. Retry with the same year and reference.");
    }
  });

  server.registerTool("get_report_status", {
    title: "Check a sales report",
    description: "Check your report's current step and read the short summary after publication.",
    inputSchema: statusInput, outputSchema: statusOutput, annotations: readOnly,
  }, async ({ runId }) => {
    try {
      const record = await readReport(forTenant, tenant, runId);
      if (!record) return failure("This report could not be found. Use an ID from a report you started in this company.");
      let { state, reason } = record;
      if (state === "queued" || state === "reading" || state === "waiting") {
        const runtime = await workflow.get(runId).then(instance => instance.status()).catch(() => null);
        if (runtime?.status === "errored" || runtime?.status === "terminated") {
          state = "failed";
          reason = "The report run stopped. Start a fresh report with a new reference.";
        }
      }
      return success(reason ?? `Sales report is ${state}.`, statusOutput.parse({ runId, year: record.report_year, state, reason, report: record.summary }));
    } catch {
      return failure("Could not read the report status. Try the same ID again.");
    }
  });

  server.registerTool(approveReportTool, {
    title: "Approve a company sales report for publication",
    description: "Allow a pending report in the connected company to publish into its starter's private results. Requires a company admin with sales:write.",
    inputSchema: statusInput, outputSchema: approvalOutput, annotations: writesReport,
  }, async ({ runId }) => {
    if (!canWrite || tenant.role !== "admin") return failure("A company admin with sales:write must approve the report.");
    try {
      const record = await forTenant(db => db.query<{ state: ReportState }>(`SELECT state FROM sales.reports
        WHERE org_id = $1 AND run_id = $2`, [tenant.orgId, runId]));
      if (record.rows[0]?.state === "published") return success("This report is already published.", { runId, submitted: true });
      if (record.rows[0]?.state !== "waiting") return failure("No report is waiting for approval with that ID in this company.");
      const instance = await workflow.get(runId);
      await instance.sendEvent({ type: "report-approval", payload: reportApproval.parse({
        runId, orgId: tenant.orgId, userId: tenant.userId, requestId: crypto.randomUUID(),
      }) });
      return success("Approval sent. Check report status to confirm publication.", approvalOutput.parse({ runId, submitted: true }));
    } catch {
      return failure("Could not confirm approval. Check report status before trying again.");
    }
  });
}
