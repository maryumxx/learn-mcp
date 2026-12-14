import { ProtocolError, ProtocolErrorCode, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { reportUnits } from "./billing-data";
import { confirmationField, type ConfirmAction } from "./confirmation";
import { findMembership } from "./company";
import { reportReference, reportSizeAnswer, setReportState, type ReportRun } from "./report-data";
import { reportId, reportSummary, reportYear } from "./report-ui-data";
import { queueReport, readReport } from "./report-tools";
import { failure, success } from "./sales-tools";
import type { TenantContext } from "./tenant";
import type { ForTenant } from "./tenant-db";

export const taskExtensionId = "io.modelcontextprotocol/tasks";
export const reportTaskTool = "generate_sales_report";
export const taskWidgetUri = "ui://stockroom/task-status.html";
const confirmationKey = "confirm-report-size";
const clientCapability = z.looseObject({
  "io.modelcontextprotocol/protocolVersion": z.literal("2026-07-28"),
  "io.modelcontextprotocol/clientCapabilities": z.looseObject({ extensions: z.record(z.string(), z.unknown()) }),
});
const taskInput = z.strictObject({
  year: reportYear, throughYear: reportYear.optional().describe("Last calendar year to include, up to two years after year."),
  reference: reportReference.optional(), confirmation: confirmationField,
});
const taskIdInput = z.object({ taskId: reportId });
const response = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept"), content: z.object({ confirm: z.boolean() }) }),
  z.object({ action: z.enum(["decline", "cancel"]) }),
]);
const updateInput = taskIdInput.extend({ inputResponses: z.record(z.string(), z.unknown()).optional() });
const ack = z.object({});

function supportsTasks(ctx: ServerContext) {
  const capability = clientCapability.safeParse(ctx.mcpReq.envelope);
  return capability.success && Object.hasOwn(capability.data["io.modelcontextprotocol/clientCapabilities"].extensions, taskExtensionId);
}

function invalid(message: string) {
  return new ProtocolError(ProtocolErrorCode.InvalidParams, message);
}

function checkNegotiation(ctx: ServerContext) {
  if (!supportsTasks(ctx)) throw invalid("Declare the Tasks extension in this request or use the sales report tools.");
}

type OwnedReport = NonNullable<Awaited<ReturnType<typeof readReport>>>;

function taskMetadata(taskId: string, record: OwnedReport) {
  return { taskId, createdAt: record.created_at.toISOString(), lastUpdatedAt: record.updated_at.toISOString(), ttlMs: null, pollIntervalMs: 4_000 };
}

function sizeConfirmation(record: OwnedReport) {
  const finalYear = record.through_year ?? record.report_year;
  return {
    [confirmationKey]: { method: "elicitation/create", params: {
      mode: "form", message: `Generate a sales report for ${finalYear - record.report_year + 1} calendar years (${record.report_year}–${finalYear})?`,
      requestedSchema: {
        type: "object", properties: { confirm: { type: "boolean", title: "Generate the report" } }, required: ["confirm"],
      },
    } },
  };
}

export async function cancelReportTask(workflow: Workflow<ReportRun>, forTenant: ForTenant, tenant: TenantContext, taskId: string) {
  const record = await readReport(forTenant, tenant, taskId);
  if (!record) throw invalid("This task could not be found in your company.");
  const stopped = await setReportState(forTenant, { orgId: tenant.orgId, userId: tenant.userId, requestId: taskId }, "cancelled", "Cancelled by the report starter.");
  if (!stopped && record.state !== "cancelled") return;
  const instance = await workflow.get(taskId);
  const runtime = await instance.status();
  if (!["terminated", "complete", "errored", "unknown"].includes(runtime.status)) await instance.terminate();
}

export function registerReportTasks(server: McpServer, workflow: Workflow<ReportRun>, forTenant: ForTenant, tenant: TenantContext, canWrite: boolean, authDb: D1Database, confirm: ConfirmAction, chargeReport: (reference: string) => Promise<boolean>) {
  server.server.registerCapabilities({ extensions: { [taskExtensionId]: {} } });
  server.registerTool(reportTaskTool, {
    title: "Generate a sales report task",
    description: "Run a report in the background. Use an optional end year for up to three years with a confirmation. The report starter can track it until company approval.",
    inputSchema: taskInput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: { ui: { resourceUri: taskWidgetUri } },
  }, async ({ year, throughYear, reference = `task-${year}`, confirmation }, ctx) => {
    if (!canWrite) return failure("Reconnect with sales:write to run a sales report.");
    if (throughYear !== undefined && (throughYear < year || throughYear > year + 2)) return failure("Choose one to three consecutive calendar years.");
    const extended = throughYear !== undefined && throughYear > year ? throughYear : undefined;
    if (extended && !supportsTasks(ctx)) return failure("This client can use start_sales_report for a one-year report. Use a Tasks client to confirm a longer report.");
    const pending = await confirm(ctx, { tool: reportTaskTool, args: { year, throughYear: extended, reference },
      summary: `Generate this sales report using ${reportUnits} monthly units?`, phrase: "RUN" }, confirmation);
    if (pending) return pending;
    try {
      if (!await chargeReport(JSON.stringify([year, extended ?? null, reference]))) return failure(`This report needs ${reportUnits} units on a paid test plan. Check get_my_plan.`);
      const taskId = await queueReport(workflow, forTenant, tenant, year, reference, extended);
      if (!supportsTasks(ctx)) return success("Report started. Use get_report_status to check progress.", { runId: taskId });
      const record = await readReport(forTenant, tenant, taskId);
      if (!record) return failure("Could not read the report. Retry with the same reference.");
      const handle = { resultType: "task", ...taskMetadata(taskId, record), status: "working", content: [] };
      return handle;
    } catch {
      return failure("Could not confirm the task started. Retry with the same dates and reference.");
    }
  });

  server.server.setRequestHandler("tasks/get", { params: taskIdInput }, async ({ taskId }, ctx) => {
    checkNegotiation(ctx);
    const record = await readReport(forTenant, tenant, taskId);
    if (!record) throw invalid("This task could not be found in your company.");
    const task = taskMetadata(taskId, record);
    if (record.state === "published") return { ...task, status: "completed", result: success("Sales report published.", reportSummary.parse(record.summary)) };
    if (record.state === "cancelled") return { ...task, status: "cancelled", statusMessage: record.reason ?? "Cancelled." };
    if (record.state === "failed" || record.state === "refused" || record.state === "expired") {
      return { ...task, status: "failed", error: { code: ProtocolErrorCode.InternalError, message: record.reason ?? "The report ended before publication." } };
    }
    const runtime = await workflow.get(taskId).then(instance => instance.status());
    if (runtime.status === "errored") return { ...task, status: "failed", error: { code: ProtocolErrorCode.InternalError, message: "The report run stopped. Try a new reference." } };
    if (runtime.status === "terminated") return { ...task, status: "cancelled", statusMessage: "The report run was terminated." };
    if (record.state === "size_confirmation") return { ...task, status: "input_required", inputRequests: sizeConfirmation(record) };
    const statusMessage = record.state === "waiting" ? "Waiting for a company admin to approve publication." : `Report is ${record.state}.`;
    return { ...task, status: "working", statusMessage };
  });

  server.server.setRequestHandler("tasks/update", { params: updateInput, result: ack }, async ({ taskId, inputResponses }, ctx) => {
    checkNegotiation(ctx);
    if (!canWrite || !await findMembership(authDb, tenant.userId, tenant.orgId)) throw invalid("An active member with sales:write must confirm the report.");
    const record = await readReport(forTenant, tenant, taskId);
    if (record?.state !== "size_confirmation") throw invalid("No report of yours is waiting for size confirmation.");
    const answer = response.safeParse((inputResponses ?? ctx.mcpReq.inputResponses)?.[confirmationKey]);
    if (!answer.success) throw invalid("Send the answer to the outstanding report-size confirmation.");
    const instance = await workflow.get(taskId);
    await instance.sendEvent({ type: "report-size-confirmation", payload: reportSizeAnswer.parse({
      runId: taskId, orgId: tenant.orgId, userId: tenant.userId, requestId: crypto.randomUUID(),
      confirmed: answer.data.action === "accept" && answer.data.content.confirm,
    }) });
    return {};
  });

  server.server.setRequestHandler("tasks/cancel", { params: taskIdInput, result: ack }, async ({ taskId }, ctx) => {
    checkNegotiation(ctx);
    if (!canWrite) throw invalid("Reconnect with sales:write to cancel a report.");
    await cancelReportTask(workflow, forTenant, tenant, taskId);
    return {};
  });
}
