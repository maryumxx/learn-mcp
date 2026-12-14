import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { signJWT } from "better-auth/plugins/jwt";
import { beforeAll, expect, it } from "vitest";
import { createAuth, issuerFor } from "../src/auth";

const protocolVersion = "2026-07-28";
const origin = "http://127.0.0.1:8807";
const resource = `${origin}/mcp`;
const callback = `${origin}/oauth-test-callback`;
const scope = "inventory:read";
const fixture = env as Env & { TEST_MIGRATIONS: D1Migration[] };
let admin: { userId: string; cookie: string; token: string; orgId: string };
let clientId: string;

function send(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Host", "127.0.0.1:8807");
  return exports.default.fetch(new URL(path, origin).href, { ...init, headers });
}

function post(path: string, body: object, cookie?: string) {
  const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json", Origin: origin });
  if (cookie) headers.set("Cookie", cookie);
  return send(path, { method: "POST", headers, body: JSON.stringify(body) });
}

function redirect(response: Response, from: string) {
  if (response.status !== 302 && response.status !== 303) {
    throw new Error(`${from} expected a redirect (received HTTP ${response.status})`);
  }
  const location = response.headers.get("Location");
  if (!location) throw new Error(`${from} did not return a location`);
  const url = new URL(location, origin);
  if (url.searchParams.has("error")) {
    throw new Error(`${from}: ${url.searchParams.get("error")} ${url.searchParams.get("error_description") ?? ""}`);
  }
  return url;
}

function oauthRedirect(result: { url?: string }, from: string) {
  if (!result.url) throw new Error(`${from} did not return a continuation URL`);
  return new URL(result.url, origin);
}

async function registerClient(redirectUri = callback) {
  return post("/api/auth/oauth2/register", {
    client_name: "Stockroom local test client",
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
}

async function createAccount(name: string, signedQuery?: string) {
  const email = `${crypto.randomUUID()}@example.test`;
  const password = `test-${crypto.randomUUID()}`;
  const response = await post("/api/auth/sign-up/email", {
    name, email, password,
    oauth_query: signedQuery,
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0];
  if (!cookie) throw new Error("Sign up did not issue a session cookie");
  return { cookie, email, password, result: await response.json<{ url?: string; user?: { id: string } }>() };
}

async function startAuthorization(cookie?: string, redirectUri = callback, requestedScope = scope) {
  const verifier = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const state = crypto.randomUUID();
  const query = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirectUri, resource, scope: requestedScope,
    state, code_challenge: challenge, code_challenge_method: "S256",
  });
  const headers = new Headers({ Accept: "text/html" });
  if (cookie) headers.set("Cookie", cookie);
  const response = await send(`/api/auth/oauth2/authorize?${query}`, { headers, redirect: "manual" });
  return { verifier, state, response };
}

async function chooseCompany(cookie: string, url: URL, orgId: string) {
  const selected = await post("/select-company", { company: orgId, oauth_query: url.search.slice(1) }, cookie);
  if (!selected.ok) throw new Error(`Company selection failed with ${selected.status}`);
  const continued = await post("/api/auth/oauth2/continue", { postLogin: true, oauth_query: url.search.slice(1) }, cookie);
  if (!continued.ok) throw new Error(`Company continuation failed with ${continued.status}`);
  return oauthRedirect(await continued.json(), "Company continuation");
}

function exchangeToken(fields: Record<string, string>) {
  return send("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, resource, ...fields }),
  });
}

async function finishAuthorization(cookie: string, consent: URL, verifier: string, state: string) {
  expect(consent.pathname).toBe("/consent");
  const allowed = await post("/api/auth/oauth2/consent", { accept: true, oauth_query: consent.search.slice(1) }, cookie);
  if (!allowed.ok) throw new Error(`Consent failed with ${allowed.status}`);
  const destination = oauthRedirect(await allowed.json(), "Consent");
  expect(destination.origin + destination.pathname).toBe(callback);
  expect(destination.searchParams.get("state")).toBe(state);
  expect(destination.searchParams.get("iss")).toBe(`${origin}/api/auth`);
  const code = destination.searchParams.get("code");
  if (!code) throw new Error(`OAuth callback did not contain a code (${destination.searchParams.get("error")})`);
  const token = await exchangeToken({
    grant_type: "authorization_code", redirect_uri: callback, code, code_verifier: verifier,
  });
  if (!token.ok) throw new Error(`Token request failed with ${token.status}`);
  const result = await token.json<{ access_token: string; refresh_token?: string }>();
  if (!result.access_token) throw new Error("Token response did not contain an access token");
  return result;
}

async function tokenFor(user: { cookie: string }, orgId: string, requestedScope = scope) {
  const authorization = await startAuthorization(user.cookie, callback, requestedScope);
  const companyPage = redirect(authorization.response, "Authorize");
  expect(companyPage.pathname).toBe("/select-company");
  const consent = await chooseCompany(user.cookie, companyPage, orgId);
  const token = await finishAuthorization(user.cookie, consent, authorization.verifier, authorization.state);
  return token.access_token;
}

beforeAll(async () => {
  await applyD1Migrations(env.AUTH_DB, fixture.TEST_MIGRATIONS);
  const registered = await registerClient();
  expect(registered.status).toBe(201);
  ({ client_id: clientId } = await registered.json<{ client_id: string }>());
  const account = await createAccount("Stockroom Admin");
  const userId = account.result.user?.id;
  if (!userId) throw new Error("Sign up did not create the test administrator");
  const orgId = `personal-${userId}`;
  admin = { ...account, userId, orgId, token: await tokenFor(account, orgId) };
}, 30_000);

function sendMcpRequest(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  token: string | null = admin.token,
  clientCapabilities: Record<string, unknown> = {},
) {
  const headers = new Headers({
    // The in-process fetch lacks the Host header an HTTP client sends.
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": protocolVersion,
    "Mcp-Method": method,
  });
  if (name) headers.set("Mcp-Name", name);
  if (token) headers.set("Authorization", `Bearer ${token}`);

  return send("/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": protocolVersion,
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-tests", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
        },
      },
    }),
  });
}


async function callTool<Data = unknown>(name: string, args: Record<string, unknown>, token = admin.token) {
  const response = await sendMcpRequest(1, "tools/call", { name, arguments: args }, name, token);
  expect(response.status).toBe(200);
  expect(response.headers.has("Mcp-Session-Id")).toBe(false);
  const reply = await response.json<{
    id: number;
    error?: unknown;
    result: { isError?: boolean; content: { text: string }[]; structuredContent: Data };
  }>();
  expect(reply.id).toBe(1);
  expect(reply.error).toBeUndefined();
  return reply.result;
}

it("advertises the four inventory views and challenges unauthenticated requests", async () => {
  expect((await sendMcpRequest(1, "tools/list", {}, undefined, null)).status).toBe(401);
  const reply = await sendMcpRequest(2, "tools/list");
  expect(reply.status).toBe(200);
  const { result } = await reply.json<{ result: { tools: { name: string; _meta?: { ui?: { resourceUri: string } } }[] } }>();
  for (const [name, uri] of Object.entries({ list_stock: "ui://inventory/stock.html", open_reorder_form: "ui://inventory/reorder.html",
    get_purchase_order: "ui://inventory/purchase.html", get_inventory_kpis: "ui://inventory/kpis.html" })) {
    expect(result.tools.find(tool => tool.name === name)?._meta?.ui?.resourceUri).toBe(uri);
    const resource = await sendMcpRequest(3, "resources/read", { uri }, uri);
    expect(await resource.text()).toContain("Stockroom Inventory");
  }
});

it("keeps reorder drafts isolated and requires confirmation to discard them", async () => {
  const account = await createAccount("Inventory staff fixture");
  const writer = await tokenFor(account, `personal-${account.result.user?.id}`, "inventory:read inventory:write");
  const update = await callTool("update_reorder_draft", { supplierId: "SUP-01", items: [{ sku: "BOX-10", quantity: 5 }] }, writer);
  expect(update.structuredContent).toMatchObject({ draft: { items: [{ sku: "BOX-10", quantity: 5 }] } });
  expect((await callTool("view_reorder_draft", {})).structuredContent).toEqual({ draft: null });
  const first = await callTool<{ confirmationToken: string }>("discard_reorder_draft", {}, writer);
  expect(first.structuredContent).toMatchObject({ confirmationRequired: true });
  const confirmation = { token: first.structuredContent.confirmationToken, phrase: "DISCARD" };
  expect((await callTool("discard_reorder_draft", { confirmation }, writer)).structuredContent).toEqual({ cleared: true });
  expect((await callTool("view_reorder_draft", {}, writer)).structuredContent).toEqual({ draft: null });
});

it("refuses a staff purchase and a caller-provided company before opening the database", async () => {
  const account = await createAccount("Inventory role fixture");
  const userId = account.result.user?.id;
  const orgId = `personal-${userId}`;
  const writer = await tokenFor(account, orgId, "inventory:read inventory:write");
  await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(userId, orgId).run();
  const result = await callTool("create_purchase_order", { supplierId: "SUP-01", reference: "TEST-1", items: [{ sku: "BOX-10", quantity: 5 }] }, writer);
  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain("manager");
  expect((await callTool("list_stock", { orgId: "other-company" })).isError).toBe(true);
});

it("accepts a valid token for Inventory and refuses a token signed for another audience", async () => {
  const auth = createAuth({ origin, db: env.AUTH_DB, secret: "fixed-test-fixture-secret-for-vitest-only-2026" });
  const session = await env.AUTH_DB.prepare("SELECT id FROM session WHERE userId = ? AND activeOrganizationId = ?")
    .bind(admin.userId, admin.orgId).first<{ id: string }>();
  if (!session) throw new Error("Expected an Inventory session in the fixture.");
  const context = { context: await auth.$context } as Parameters<typeof signJWT>[0];
  const issue = (aud: string) => signJWT(context, { header: { typ: "at+jwt" }, payload: {
    iss: issuerFor(origin), aud, sub: admin.userId, org_id: admin.orgId, sid: session.id,
    client_id: clientId, scope: "inventory:read", exp: Math.floor(Date.now() / 1000) + 60,
  } });
  expect((await sendMcpRequest(1, "tools/list", {}, undefined, await issue(resource))).status).toBe(200);
  expect((await sendMcpRequest(2, "tools/list", {}, undefined, await issue(`${origin}/separate-resource`))).status).toBe(401);
});
