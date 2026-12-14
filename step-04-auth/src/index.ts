// Initialize Zod before the SDK modules build their schemas in Wrangler's bundle.
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { authBasePath, createAuth, isAllowedCallback, isLoopback } from "./auth";
import { serveAuthPage } from "./auth-pages";
import { registerCompanyTools } from "./company-tools";
import { authenticateMcp, protectedMetadata } from "./mcp-auth";
import { registerNoteResources, registerNotesPrompt } from "./note-context";
import { NoteStore } from "./note-store";
import { registerNoteTools } from "./notes";

const identitySchema = z.object({ userId: z.string(), orgId: z.string(), role: z.enum(["admin", "member"]) });
const authRoutes = new Set([
  "/oauth2/authorize", "/oauth2/register", "/oauth2/continue", "/oauth2/consent", "/oauth2/token", "/oauth2/revoke",
  "/jwks", "/sign-in/email", "/sign-up/email", "/sign-out",
]);
const authPageRoutes = new Set(["/sign-in", "/select-company", "/consent"]);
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
  const identity = identitySchema.parse(authInfo?.extra);
  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" }, {
    // The stateless handler's notification bus is shared, so private notes emit no list changes.
    capabilities: { resources: { listChanged: false }, prompts: { listChanged: false } },
  });
  const store = new NoteStore(env.NOTES, identity);
  registerNoteTools(server, store);
  registerCompanyTools(server, env.AUTH_DB, identity);
  registerNoteResources(server, store);
  registerNotesPrompt(server);
  return server;
}, { route: "/mcp", corsOptions: false });

export default {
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
      const verified = await authenticateMcp(request, auth, settings);
      if (verified instanceof Response) return verified;
      return privateResponse(await handleMcp.fetch(request, { authInfo: verified }));
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env & { BETTER_AUTH_URL?: string; BETTER_AUTH_SECRET?: string }>;
