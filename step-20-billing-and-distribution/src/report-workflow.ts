import { WorkflowEntrypoint, tracing, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { isLoopback } from "./auth";
import { findMembership } from "./company";
import { compileReport, finishReport, ReportRangeError, reportApproval, reportRun, reportSizeAnswer, setReportState, type ReportApproval, type ReportRun, type ReportSizeAnswer } from "./report-data";
import { resolveBackgroundTenant, routeTenantDatabase } from "./tenant";
import type { ForTenant } from "./tenant-db";
import { traceDatabase } from "./telemetry";
import { companyPlan } from "./billing-data";

type ReportBindings = Env & Parameters<typeof routeTenantDatabase>[0];

export class GenerateSalesReport extends WorkflowEntrypoint<ReportBindings, ReportRun> {
  private async confirmSize(step: WorkflowStep, forTenant: ForTenant, run: ReportRun) {
    const waiting = await step.do("Request confirmation for a multi-year report", async () => setReportState(forTenant, run, "size_confirmation"));
    if (!waiting) return false;
    // Periodic membership checks also catch revocations when the client never reconnects.
    for (let interval = 1; interval <= 24; interval++) {
      const input = await step.waitForEvent<ReportSizeAnswer>(`Wait for size confirmation ${interval}`, {
        type: "report-size-confirmation", timeout: "1 hour",
      }).catch(() => null);
      const outcome = await step.do(`Check confirmation and membership ${interval}`, async () => {
        const member = await findMembership(this.env.AUTH_DB, run.userId, run.orgId);
        if (!member) return "removed";
        if (!input) return "waiting";
        const answer = reportSizeAnswer.parse(input.payload);
        if (answer.orgId !== run.orgId || answer.userId !== run.userId || answer.runId !== run.requestId) {
          throw new Error("Size confirmation does not match this report.");
        }
        return answer.confirmed ? "confirmed" : "declined";
      });
      if (outcome === "waiting") continue;
      if (outcome === "confirmed") return true;
      const reason = outcome === "removed" ? "The starter is no longer a company member." : "The starter declined the multi-year report.";
      await step.do(`Cancel report after confirmation check ${interval}`, async () => setReportState(forTenant, run, "cancelled", reason));
      return false;
    }
    await step.do("Expire report size confirmation", async () => setReportState(forTenant, run, "expired", "Size confirmation was not received within 24 hours."));
    return false;
  }

  async run(event: WorkflowEvent<ReportRun>, step: WorkflowStep) {
    const run = reportRun.parse(event.payload);
    if (run.requestId !== event.instanceId) throw new Error("Workflow ID does not match the report.");
    const local = isLoopback(this.env.BETTER_AUTH_URL);
    const tenant = await step.do("Resolve company and check current membership", async () => resolveBackgroundTenant(this.env.AUTH_DB, run));
    if (!tenant) return;
    const forTenant = traceDatabase(routeTenantDatabase(this.env, tenant.context, local));
    if (!tenant.role) {
      await step.do("Refuse report from a former company member", async () => setReportState(forTenant, run, "refused", "The starter is no longer a company member."));
      return;
    }
    if (!await step.do("Check that the company has a paid plan", async () => (await companyPlan(forTenant, run.orgId)).plan !== "free")) {
      await step.do("Refuse report after billing changed", async () => setReportState(forTenant, run, "refused", "The company's paid plan ended."));
      return;
    }
    if (run.throughYear && run.throughYear > run.year && !await this.confirmSize(step, forTenant, run)) return;
    const started = await step.do("Mark report as reading sales", async () => setReportState(forTenant, run, "reading"));
    if (!started) return;
    const compiled = await step.do("Read the year in pages and total sales", {
      retries: { limit: 3, delay: "3 seconds", backoff: "exponential" }, timeout: "5 minutes",
    }, async () => {
      try {
        return { report: await tracing.enterSpan("stockroom.workflow.compile_report", () => compileReport(forTenant, run.orgId, run.year, run.throughYear)) };
      } catch (error) {
        if (error instanceof ReportRangeError) return { problem: error.message };
        throw error;
      }
    });
    if (!compiled.report) {
      await step.do("Record unsupported report size", async () => setReportState(forTenant, run, "failed", compiled.problem));
      return;
    }
    const waiting = await step.do("Save report draft and mark as waiting", async () => setReportState(forTenant, run, "waiting", null, compiled.report));
    if (!waiting) return;

    const eventResult = await step.waitForEvent<ReportApproval>("Wait for company admin approval", {
      type: "report-approval", timeout: "24 hours",
    }).catch(() => null);
    if (!eventResult) {
      await step.do("Expire report approval", async () => setReportState(forTenant, run, "expired", "Approval was not received within 24 hours."));
      return;
    }
    const approval = reportApproval.parse(eventResult.payload);
    await step.do("Re-check current authority and publish", async () => finishReport(forTenant, run, approval,
      (userId, orgId) => findMembership(this.env.AUTH_DB, userId, orgId), true));
  }
}
