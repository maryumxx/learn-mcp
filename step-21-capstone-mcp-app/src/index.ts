import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { env, tracing } from "cloudflare:workers";
import { authBasePath, createAuth, inventoryScope, inventoryWriteScope, isAllowedCallback, isLoopback } from "./auth";
import { serveAuthPage } from "./auth-pages";
import { actionConfirmation } from "./confirmation";
import { inventoryReads, inventoryWrites, registerInventoryResources, registerInventoryTools } from "./inventory-tools";
import { inviteStaffTool, registerInventoryMembers } from "./inventory-members";
import { authenticateMcp, protectedMetadata } from "./mcp-auth";
import { auditTool, boundedMcpRequest, toolOutcome } from "./request-security";
import { traceDatabase } from "./telemetry";
import { routeTenantDatabase, tenantContext } from "./tenant";
import { userState } from "./user-state";
import { registerWidgets } from "./widgets";
export { UserState } from "./user-state";

type Bindings = Env & { BETTER_AUTH_SECRET?: string; CONFIRMATION_SECRET?: string; HYPERDRIVE?: Hyperdrive; LOCAL_DATABASE_URL?: string };
const bindings: Bindings = env;
const oauthPaths = new Set(["/oauth2/authorize", "/oauth2/register", "/oauth2/continue", "/oauth2/consent", "/oauth2/token", "/oauth2/revoke", "/jwks", "/sign-in/email", "/sign-up/email", "/sign-out"]);
const browserPaths = new Set(["/sign-in", "/select-company", "/consent", "/invite"]);
const writeNames = new Set<string>([...inventoryWrites, inviteStaffTool]);
const toolNames = new Set<string>([...inventoryReads, ...writeNames]);
const registerClient = z.object({ redirect_uris: z.array(z.string()).min(1).max(4),
  token_endpoint_auth_method: z.enum(["none", "client_secret_post", "client_secret_basic"]).optional(), jwks_uri: z.never().optional(), request_uris: z.never().optional() });

const handleMcp = createMcpHandler(({ authInfo }) => {
  const tenant = tenantContext.parse(authInfo?.extra);
  const server = new McpServer({ name: "learn-mcp-step-21", version: "1.0.0" });
  const forTenant = traceDatabase(routeTenantDatabase(bindings, tenant, isLoopback(bindings.BETTER_AUTH_URL)));
  const state = userState(bindings.USER_STATE, tenant);
  const canWrite = authInfo?.scopes.includes(inventoryWriteScope) ?? false;
  registerInventoryTools(server, forTenant, tenant, state, canWrite,
    actionConfirmation(bindings.CONFIRMATION_SECRET, tenant, state));
  registerInventoryMembers(server, { db: bindings.AUTH_DB, origin: bindings.BETTER_AUTH_URL, secret: bindings.BETTER_AUTH_SECRET! }, tenant, canWrite);
  registerInventoryResources(server, forTenant, tenant.orgId);
  registerWidgets(server);
  return server;
}, { route: "/mcp", corsOptions: false });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = env.BETTER_AUTH_URL;
    const secret = env.BETTER_AUTH_SECRET;
    if (!secret || secret.length < 32 || secret === "replace-with-your-own-random-secret") return new Response("Configure the Worker OAuth secret.", { status: 503 });
    if (origin !== url.origin || !(url.protocol === "https:" || isLoopback(origin))) return new Response("Unrecognized server origin", { status: 400 });
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp" && request.method === "GET") return Response.json(protectedMetadata(origin));
    const settings = { origin, secret, db: env.AUTH_DB };
    const auth = createAuth(settings);
    if (url.pathname === "/.well-known/oauth-authorization-server/api/auth" && request.method === "GET") return oauthProviderAuthServerMetadata(auth)(request);
    if (url.pathname === "/api/auth/.well-known/openid-configuration" && request.method === "GET") return oauthProviderOpenIdConfigMetadata(auth)(request);
    if (browserPaths.has(url.pathname)) return serveAuthPage(request, auth, settings);
    if (url.pathname.startsWith(`${authBasePath}/`) && oauthPaths.has(url.pathname.slice(authBasePath.length))) {
      if (url.pathname === `${authBasePath}/oauth2/register` && request.method === "POST") {
        const valid = registerClient.safeParse(await request.clone().json().catch(() => null));
        if (!valid.success || !valid.data.redirect_uris.every(uri => isAllowedCallback(uri, origin))) return Response.json({ error: "invalid_client_metadata" }, { status: 400 });
      }
      return auth.handler(request);
    }
    if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });
    if (request.headers.has("Origin") && request.headers.get("Origin") !== origin) return new Response("Unrecognized request origin", { status: 403 });
    const method = request.headers.get("Mcp-Method") ?? "";
    const name = request.headers.get("Mcp-Name") ?? "";
    const loggedName = toolNames.has(name) ? name : "";
    const writing = request.method === "POST" && method === "tools/call" && writeNames.has(name);
    const actor = await authenticateMcp(request, auth, settings, writing ? [inventoryScope, inventoryWriteScope] : [inventoryScope]);
    if (actor instanceof Response) return actor;
    const tenant = tenantContext.parse(actor.extra);
    const rate = await userState(env.USER_STATE, tenant).recordCall(writing);
    if (!rate.allowed) return Response.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(rate.retryAfter), "Cache-Control": "no-store" } });
    const bounded = await boundedMcpRequest(request);
    if (bounded instanceof Response) return bounded;
    const started = Date.now();
    const response = await tracing.enterSpan("stockroom.inventory.mcp", span => {
      if (loggedName) span.setAttribute("stockroom.tool", loggedName);
      return handleMcp.fetch(bounded, { authInfo: actor });
    });
    if (method === "tools/call") auditTool(tenant, method, loggedName, started, response.status, await toolOutcome(response));
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  },
} satisfies ExportedHandler<Bindings>;
