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
export { UserState } from "./user-state";
export { GenerateSalesReport } from "./report-workflow";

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
};
const bindings: Bindings = env;

const authRoutes = new Set([
  "/oauth2/authorize", "/oauth2/register", "/oauth2/continue", "/oauth2/consent", "/oauth2/token", "/oauth2/revoke",
  "/jwks", "/sign-in/email", "/sign-up/email", "/sign-out",
]);
const authPageRoutes = new Set(["/sign-in", "/select-company", "/consent", "/invite"]);
const writeTools = new Set<string>([createOrderToolName, ...companyWriteTools, ...retrievalWriteTools, updatePlaybookTool, ...draftWriteTools, importToolName, startReportTool, approveReportTool, reportTaskTool]);
const writeMethods = new Set(["tasks/update", "tasks/cancel"]);
const auditedTools = new Set([...writeTools, "answer_business_question", "compare_designs", "describe_schema", "find_products",
  "get_company_settings", "get_import_status", "get_report_status", "get_sales_summary", "list_company_members", "list_my_companies",
  "list_orders", "list_recent_events", "open_order_form", "search_sales_policy", "view_draft", salesKpiTool]);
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
  const server = new McpServer({ name: "learn-mcp-step-19", version: "1.0.0" });
  const canWrite = authInfo?.scopes.includes(salesWriteScope) ?? false;
  const state = userState(env.USER_STATE, tenant);
  const confirm = actionConfirmation(bindings.CONFIRMATION_SECRET, tenant, state);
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
  registerReportTools(server, bindings.SALES_REPORT, forTenant, tenant, canWrite, taskWidgetUri);
  registerReportTasks(server, bindings.SALES_REPORT, forTenant, tenant, canWrite, env.AUTH_DB);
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
