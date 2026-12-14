// Initialize Zod before the SDK modules build their schemas in Wrangler's bundle.
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { env, tracing } from "cloudflare:workers";
import { authBasePath, createAuth, isAllowedCallback, isLoopback, salesScope, salesWriteScope } from "./auth";
import { serveAuthPage } from "./auth-pages";
import { companyWriteTools, registerCompanyTools } from "./company-tools";
import { authenticateMcp, protectedMetadata } from "./mcp-auth";
import { registerSalesTools } from "./sales-tools";
import { createOrderToolName, registerOrderTools } from "./order-tools";
import { routeTenantDatabase, tenantContext } from "./tenant";
import { workerEmbedder } from "./embedding";
import { registerRetrievalTools, retrievalWriteTools } from "./retrieval-tools";
import { registerWidgets } from "./widgets";
import { registerPlaybookTool, registerSalesSkills, updatePlaybookTool } from "./skills";
import { draftWriteTools, registerDraftTools } from "./draft-tools";
import { userState } from "./user-state";
import { consumeOrderImports, importToolName, registerImportTools, type ImportMessage } from "./order-imports";
import { approveReportTool, registerReportTools, startReportTool } from "./report-tools";
import { registerReportTasks, reportTaskTool, taskWidgetUri } from "./report-tasks";
import { consumeSalesEvents, enqueueOrderEvent, registerEvents } from "./event-tools";
import type { OrderEventMessage } from "./events-data";
import { actionConfirmation } from "./confirmation";
import { auditTool, boundedMcpRequest, toolOutcome } from "./request-security";
import { traceDatabase } from "./telemetry";
import { registerDashboardTools, salesKpiTool } from "./dashboard-tools";
import { billingDenied, billingForRequest, handleStripeWebhook, planTool, registerBillingTools, upgradeTool } from "./billing-tools";
import { companyBilling, stripeDirectory } from "./billing-state";
import { reportUnits } from "./billing-data";
export { UserState } from "./user-state";
export { GenerateSalesReport } from "./report-workflow";
export { CompanyBilling, StripeDirectory } from "./billing-state";

type Bindings = Env & {
  BETTER_AUTH_URL?: string;
  BETTER_AUTH_SECRET?: string;
  HYPERDRIVE?: Hyperdrive;
  ENTERPRISE_HYPERDRIVE?: Hyperdrive;
  LOCAL_DATABASE_URL?: string;
  LOCAL_ENTERPRISE_DATABASE_URL?: string;
  AI?: Ai;
  EMBEDDING_MODE?: string;
  CONFIRMATION_SECRET?: string;
  STRIPE_TEST_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_TEAM_PRICE?: string;
  STRIPE_SCALE_PRICE?: string;
};
const bindings: Bindings = env;

const authRoutes = new Set([
  "/oauth2/authorize", "/oauth2/register", "/oauth2/continue", "/oauth2/consent", "/oauth2/token", "/oauth2/revoke",
  "/jwks", "/sign-in/email", "/sign-up/email", "/sign-out",
]);
const authPageRoutes = new Set(["/sign-in", "/select-company", "/consent", "/invite"]);
const writeTools = new Set<string>([createOrderToolName, ...companyWriteTools, ...retrievalWriteTools, updatePlaybookTool, ...draftWriteTools, importToolName, startReportTool, approveReportTool, reportTaskTool, upgradeTool]);
const reportTools = new Set<string>([startReportTool, reportTaskTool]);
const planExempt = new Set([planTool, upgradeTool]);
const writeMethods = new Set(["tasks/update", "tasks/cancel"]);
const auditedTools = new Set([...writeTools, "answer_business_question", "compare_designs", "describe_schema", "find_products",
  "get_company_settings", "get_import_status", "get_report_status", "get_sales_summary", "list_company_members", "list_my_companies",
  "list_orders", "list_recent_events", "open_order_form", "search_sales_policy", "view_draft", salesKpiTool, planTool]);
const registrationSchema = z.object({
  redirect_uris: z.array(z.string()).min(1).max(4),
  token_endpoint_auth_method: z.enum(["none", "client_secret_post", "client_secret_basic"]).optional(),
  jwks_uri: z.never().optional(),
  request_uris: z.never().optional(),
  backchannel_logout_uri: z.never().optional(),
  post_logout_redirect_uris: z.never().optional(),
});

function privateResponse(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}

const handleMcp = createMcpHandler(({ authInfo }) => {
  const tenant = tenantContext.parse(authInfo?.extra);
  const origin = bindings.BETTER_AUTH_URL!;
  const forTenant = traceDatabase(routeTenantDatabase(bindings, tenant, isLoopback(origin)));
  const server = new McpServer({ name: "learn-mcp-step-20", version: "1.0.0" });
  const canWrite = authInfo?.scopes.includes(salesWriteScope) ?? false;
  const state = userState(env.USER_STATE, tenant);
  const confirm = actionConfirmation(bindings.CONFIRMATION_SECRET, tenant, state);
  const local = isLoopback(origin);
  const fixture = local && !bindings.HYPERDRIVE && !bindings.LOCAL_DATABASE_URL;
  const billing = billingForRequest(bindings, tenant, local, fixture);
  const chargeReport = async (reference: string) => {
    const plan = await billing.plan();
    if (plan.plan === "free") return false;
    const key = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([tenant.userId, reference])))).toString("hex");
    return (await billing.charge(plan.monthlyUnits, reportUnits, key)).allowed;
  };
  registerSalesTools(server, forTenant, tenant.orgId);
  registerDashboardTools(server, forTenant, tenant.orgId);
  registerOrderTools(server, forTenant, tenant, canWrite, orderId => tracing.enterSpan("stockroom.queue.enqueue_order_event",
    () => enqueueOrderEvent(bindings.SALES_EVENTS, tenant, orderId)));
  registerCompanyTools(server, { origin, secret: bindings.BETTER_AUTH_SECRET!, db: env.AUTH_DB }, env.TENANT_SETTINGS, tenant, forTenant, canWrite, confirm);
  registerRetrievalTools(server, forTenant, tenant, canWrite, workerEmbedder(bindings.AI, isLoopback(origin) && bindings.EMBEDDING_MODE === "fixture"), confirm);
  registerWidgets(server);
  registerSalesSkills(server, forTenant, tenant);
  registerPlaybookTool(server, forTenant, tenant, canWrite, confirm);
  registerDraftTools(server, state, tenant, forTenant, canWrite, confirm);
  registerImportTools(server, forTenant, tenant, canWrite, bindings.ORDER_IMPORTS);
  registerReportTools(server, bindings.SALES_REPORT, forTenant, tenant, canWrite, taskWidgetUri, confirm, chargeReport);
  registerReportTasks(server, bindings.SALES_REPORT, forTenant, tenant, canWrite, env.AUTH_DB, confirm, chargeReport);
  registerBillingTools(server, billing, forTenant, tenant, canWrite, env.AUTH_DB, origin, companyBilling(bindings.COMPANY_BILLING, tenant.orgId),
    stripeDirectory(bindings.STRIPE_DIRECTORY), { key: bindings.STRIPE_TEST_KEY, teamPrice: bindings.STRIPE_TEAM_PRICE, scalePrice: bindings.STRIPE_SCALE_PRICE });
  registerEvents(server, forTenant, tenant, state, bindings.BETTER_AUTH_SECRET!);
  return server;
}, { route: "/mcp", corsOptions: false });

export default {
  async queue(batch, env) {
    const local = Boolean(env.BETTER_AUTH_URL && isLoopback(env.BETTER_AUTH_URL));
    const salesEvents = batch.queue.endsWith("-sales-events") || batch.queue.endsWith("-sales-events-local");
    await tracing.enterSpan(salesEvents ? "stockroom.queue.sales_events" : "stockroom.queue.order_imports",
      () => salesEvents ? consumeSalesEvents(batch, env, local) : consumeOrderImports(batch, env, local));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = env.BETTER_AUTH_URL;
    const secret = env.BETTER_AUTH_SECRET;
    if (!origin || !secret || secret.length < 32 || secret === "replace-with-your-own-random-secret") {
      return new Response("Configure the authentication URL and secret.", { status: 503 });
    }
    if (origin !== url.origin || !(url.protocol === "https:" || isLoopback(origin))) {
      return new Response("Unrecognized server origin", { status: 400 });
    }

    if (url.pathname === "/.well-known/oauth-protected-resource/mcp" && request.method === "GET") {
      return Response.json(protectedMetadata(origin));
    }
    if (url.pathname === "/billing" && request.method === "GET") {
      return new Response("Stockroom test plans\nFree: 100 units per month\nTeam: 1,000 units for USD 19.00 per month\nScale: 5,000 units for USD 49.00 per month\n\nReturn to Stockroom and ask a company admin to open test Checkout.", {
        headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    if (url.pathname === "/stripe/webhook" && request.method === "POST") {
      const bounded = await boundedMcpRequest(request);
      if (bounded instanceof Response) return bounded;
      return handleStripeWebhook(bounded, env, env.STRIPE_WEBHOOK_SECRET, isLoopback(origin));
    }

    const settings = { origin, secret, db: env.AUTH_DB };
    const auth = createAuth(settings);
    if (url.pathname === "/.well-known/oauth-authorization-server/api/auth" && request.method === "GET") {
      return oauthProviderAuthServerMetadata(auth)(request);
    }
    if (url.pathname === "/api/auth/.well-known/openid-configuration" && request.method === "GET") {
      return oauthProviderOpenIdConfigMetadata(auth)(request);
    }

    if (authPageRoutes.has(url.pathname)) return serveAuthPage(request, auth, settings);

    if (url.pathname.startsWith(`${authBasePath}/`) && authRoutes.has(url.pathname.slice(authBasePath.length))) {
      if (url.pathname === `${authBasePath}/oauth2/register` && request.method === "POST") {
        const registration = registrationSchema.safeParse(await request.clone().json().catch(() => null));
        if (!registration.success || !registration.data.redirect_uris.every(uri => isAllowedCallback(uri, origin))) {
          return Response.json({ error: "invalid_client_metadata", error_description: "Use an approved client and callback URL." }, { status: 400 });
        }
      }
      return auth.handler(request);
    }

    if (url.pathname === "/mcp") {
      if (request.headers.has("Origin") && request.headers.get("Origin") !== origin) {
        return new Response("Unrecognized request origin", { status: 403 });
      }
      const method = request.headers.get("Mcp-Method") ?? "";
      const name = request.headers.get("Mcp-Name") ?? "";
      const auditName = auditedTools.has(name) ? name : "";
      const writing = request.method === "POST" && (writeMethods.has(method)
        || (method === "tools/call" && writeTools.has(name)));
      const scopes = writing ? [salesScope, salesWriteScope] : [salesScope];
      const verified = await authenticateMcp(request, auth, settings, scopes);
      if (verified instanceof Response) return verified;
      const tenant = tenantContext.parse(verified.extra);
      const state = userState(env.USER_STATE, tenant);
      const started = Date.now();
      const rate = writing ? await state.recordWrite() : await state.recordRead();
      if (!rate.allowed) {
        if (method === "tools/call" || writeMethods.has(method)) auditTool(tenant, method, auditName, started, 429, "rate_limited");
        return Response.json({ error: "rate_limited", message: `Try again in ${rate.retryAfter} seconds.` }, {
          status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" },
        });
      }
      const bounded = await boundedMcpRequest(request);
      if (bounded instanceof Response) return bounded;
      if (method === "tools/call" && !planExempt.has(name) && auditedTools.has(name)) {
        try {
          const local = isLoopback(origin);
          const billing = billingForRequest(env, tenant, local, local && !env.HYPERDRIVE && !env.LOCAL_DATABASE_URL);
          const plan = await billing.plan();
          if (plan.plan === "free" && (reportTools.has(name) || name === importToolName)) return billingDenied(origin, "A paid test plan is required for reports and bulk imports.");
          const units = reportTools.has(name) ? 0 : 1;
          const charged = await billing.charge(plan.monthlyUnits, units);
          if (!charged.allowed) return billingDenied(origin, "This company has used its monthly allowance. Use get_my_plan to see plans and usage.");
        } catch { return Response.json({ error: "plan_unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } }); }
      }
      const result = await tracing.enterSpan("stockroom.mcp", span => {
        if (auditName) span.setAttribute("stockroom.tool", auditName);
        return handleMcp.fetch(bounded, { authInfo: verified });
      });
      if (method === "tools/call" || writeMethods.has(method)) auditTool(tenant, method, auditName, started, result.status, await toolOutcome(result));
      return privateResponse(result);
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Bindings, ImportMessage | OrderEventMessage>;
