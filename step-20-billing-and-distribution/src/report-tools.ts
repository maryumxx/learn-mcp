import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { MemberIdentity } from "./company";
import { reportUnits } from "./billing-data";
import { confirmableOutput, confirmationField, type ConfirmAction } from "./confirmation";
import { createReportRecord, reportApproval, reportReference, type ReportRun, type ReportState } from "./report-data";
import { reportId, reportYear, statusOutput } from "./report-ui-data";
import { failure, readOnly, success } from "./sales-tools";
import type { ForTenant } from "./tenant-db";

export const startReportTool = "start_sales_report";
export const approveReportTool = "approve_report";
const reportInput = z.strictObject({ year: reportYear, reference: reportReference.optional().describe("Reuse the same reference to retry, or supply a new reference for a fresh report for the same year."), confirmation: confirmationField });
const statusInput = z.strictObject({ runId: reportId });
const startOutput = z.object({ runId: reportId });
const approvalOutput = z.object({ runId: reportId, submitted: z.boolean() });
const writesReport = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export async function queueReport(workflow: Workflow<ReportRun>, forTenant: ForTenant, tenant: MemberIdentity, year: number, reference: string, throughYear?: number) {
  const runId = await createReportRecord(forTenant, tenant, year, reference, throughYear);
  try {
    await workflow.create({ id: runId, params: { orgId: tenant.orgId, userId: tenant.userId, requestId: runId, year, ...(throughYear && { throughYear }) } });
  } catch (createError) {
    // Creating with the same ID is safe when a previous request reached Workflows before losing its reply.
    const existing = await workflow.get(runId).then(run => run.status()).catch(() => null);
    if (!existing || existing.status === "unknown") throw createError;
  }
  return runId;
}

export async function readReport(forTenant: ForTenant, tenant: MemberIdentity, runId: string) {
  return forTenant(async db => {
    const { rows: [report] } = await db.query<{ report_year: number; through_year: number | null; state: ReportState; reason: string | null; summary: unknown; created_at: Date; updated_at: Date }>(`SELECT
      report_year, through_year, state, reason, created_at, updated_at, CASE WHEN state = 'published' THEN summary END AS summary
      FROM sales.reports WHERE org_id = $1 AND user_id = $2 AND run_id = $3`, [tenant.orgId, tenant.userId, runId]);
    return report;
  });
}

export function registerReportTools(server: McpServer, workflow: Workflow<ReportRun>, forTenant: ForTenant, tenant: MemberIdentity, canWrite: boolean, statusWidgetUri: string, confirm: ConfirmAction, chargeReport: (reference: string) => Promise<boolean>) {
  server.registerTool(startReportTool, {
    title: "Start a yearly sales report",
    description: "Run a report for one calendar year in the background and return a run ID. Results are private to the starter and require approval from a company admin.",
    inputSchema: reportInput, outputSchema: confirmableOutput(startOutput), annotations: writesReport,
  }, async ({ year, reference = `annual-${year}`, confirmation }, ctx) => {
    if (!canWrite) return failure("Reconnect with sales:write to start a report.");
    const pending = await confirm(ctx, { tool: startReportTool, args: { year, reference }, summary: `Generate a ${year} report using ${reportUnits} monthly units?`, phrase: "RUN" }, confirmation);
    if (pending) return pending;
    try {
      if (!await chargeReport(JSON.stringify([year, null, reference]))) return failure(`This report needs ${reportUnits} units on a paid test plan. Check get_my_plan.`);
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
    _meta: { ui: { resourceUri: statusWidgetUri } },
  }, async ({ runId }) => {
    try {
      const record = await readReport(forTenant, tenant, runId);
      if (!record) return failure("This report could not be found. Use an ID from a report you started in this company.");
      let { state, reason } = record;
      if (state === "queued" || state === "size_confirmation" || state === "reading" || state === "waiting") {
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
