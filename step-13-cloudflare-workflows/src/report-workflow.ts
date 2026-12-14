import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { isLoopback } from "./auth";
import { findMembership } from "./company";
import { compileReport, finishReport, ReportRangeError, reportApproval, reportRun, setReportState, type ReportApproval, type ReportRun } from "./report-data";
import { resolveBackgroundTenant, routeTenantDatabase } from "./tenant";

type ReportBindings = Env & Parameters<typeof routeTenantDatabase>[0];

export class GenerateSalesReport extends WorkflowEntrypoint<ReportBindings, ReportRun> {
  async run(event: WorkflowEvent<ReportRun>, step: WorkflowStep) {
    const run = reportRun.parse(event.payload);
    if (run.requestId !== event.instanceId) throw new Error("Workflow ID does not match the report.");
    const local = isLoopback(this.env.BETTER_AUTH_URL);
    const tenant = await step.do("Resolve company and check current membership", async () => resolveBackgroundTenant(this.env.AUTH_DB, run));
    if (!tenant) return;
    const forTenant = routeTenantDatabase(this.env, tenant.context, local);
    if (!tenant.role) {
      await step.do("Refuse report from a former company member", async () => setReportState(forTenant, run, "refused", "The starter is no longer a company member."));
      return;
    }
    await step.do("Mark report as reading sales", async () => setReportState(forTenant, run, "reading"));
    const compiled = await step.do("Read the year in pages and total sales", {
      retries: { limit: 3, delay: "3 seconds", backoff: "exponential" }, timeout: "5 minutes",
    }, async () => {
      try {
        return { report: await compileReport(forTenant, run.orgId, run.year) };
      } catch (error) {
        if (error instanceof ReportRangeError) return { problem: error.message };
        throw error;
      }
    });
    if (!compiled.report) {
      await step.do("Record unsupported report size", async () => setReportState(forTenant, run, "failed", compiled.problem));
      return;
    }
    await step.do("Save report draft and mark as waiting", async () => setReportState(forTenant, run, "waiting", null, compiled.report));

    const eventResult = await step.waitForEvent<ReportApproval>("Wait for company admin approval", {
      type: "report-approval", timeout: "24 hours",
    }).catch(() => null);
    if (!eventResult) {
      await step.do("Expire report approval", async () => setReportState(forTenant, run, "expired", "Approval was not received within 24 hours."));
      return;
    }
    const approval = reportApproval.parse(eventResult.payload);
    await step.do("Re-check current authority and publish", async () => finishReport(forTenant, run, approval,
      (userId, orgId) => findMembership(this.env.AUTH_DB, userId, orgId)));
  }
}
