// Initialize Zod before the SDK modules build their schemas in Wrangler's bundle.
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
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
};
const bindings: Bindings = env;

const authRoutes = new Set([
  "/oauth2/authorize", "/oauth2/register", "/oauth2/continue", "/oauth2/consent", "/oauth2/token", "/oauth2/revoke",
  "/jwks", "/sign-in/email", "/sign-up/email", "/sign-out",
]);
const authPageRoutes = new Set(["/sign-in", "/select-company", "/consent", "/invite"]);
const writeTools = new Set<string>([createOrderToolName, ...companyWriteTools, ...retrievalWriteTools, updatePlaybookTool, ...draftWriteTools, importToolName, startReportTool, approveReportTool, reportTaskTool]);
const writeMethods = new Set(["tasks/update", "tasks/cancel"]);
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
  const forTenant = routeTenantDatabase(bindings, tenant, isLoopback(origin));
  const server = new McpServer({ name: "learn-mcp-step-15", version: "1.0.0" });
  const canWrite = authInfo?.scopes.includes(salesWriteScope) ?? false;
  registerSalesTools(server, forTenant, tenant.orgId);
  registerOrderTools(server, forTenant, tenant, canWrite, orderId => enqueueOrderEvent(bindings.SALES_EVENTS, tenant, orderId));
  registerCompanyTools(server, { origin, secret: bindings.BETTER_AUTH_SECRET!, db: env.AUTH_DB }, env.TENANT_SETTINGS, tenant, forTenant, canWrite);
  registerRetrievalTools(server, forTenant, tenant, canWrite, workerEmbedder(bindings.AI, isLoopback(origin) && bindings.EMBEDDING_MODE === "fixture"));
  registerWidgets(server);
  registerSalesSkills(server, forTenant, tenant);
  registerPlaybookTool(server, forTenant, tenant, canWrite);
  registerDraftTools(server, userState(env.USER_STATE, tenant), tenant, forTenant, canWrite);
  registerImportTools(server, forTenant, tenant, canWrite, bindings.ORDER_IMPORTS);
  registerReportTools(server, bindings.SALES_REPORT, forTenant, tenant, canWrite, taskWidgetUri);
  registerReportTasks(server, bindings.SALES_REPORT, forTenant, tenant, canWrite, env.AUTH_DB);
  registerEvents(server, forTenant, tenant, userState(env.USER_STATE, tenant), bindings.BETTER_AUTH_SECRET!);
  return server;
}, { route: "/mcp", corsOptions: false });

export default {
  async queue(batch, env) {
    const local = Boolean(env.BETTER_AUTH_URL && isLoopback(env.BETTER_AUTH_URL));
    if (batch.queue.endsWith("-sales-events") || batch.queue.endsWith("-sales-events-local")) {
      await consumeSalesEvents(batch, env, local);
    } else {
      await consumeOrderImports(batch, env, local);
    }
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
      const writing = request.method === "POST" && (writeMethods.has(method)
        || (method === "tools/call" && writeTools.has(request.headers.get("Mcp-Name") ?? "")));
      const scopes = writing ? [salesScope, salesWriteScope] : [salesScope];
      const verified = await authenticateMcp(request, auth, settings, scopes);
      if (verified instanceof Response) return verified;
      if (writing) {
        const tenant = tenantContext.parse(verified.extra);
        const rate = await userState(env.USER_STATE, tenant).recordWrite();
        if (!rate.allowed) return Response.json({ error: "rate_limited", message: `Try again in ${rate.retryAfter} seconds.` }, {
          status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" },
        });
      }
      return privateResponse(await handleMcp.fetch(request, { authInfo: verified }));
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Bindings, ImportMessage | OrderEventMessage>;
