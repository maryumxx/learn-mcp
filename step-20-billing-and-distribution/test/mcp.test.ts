import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { signJWT } from "better-auth/plugins/jwt";
import { beforeAll, expect, it, vi } from "vitest";
import { createAuth, issuerFor } from "../src/auth";

const protocolVersion = "2026-07-28";
const origin = "http://127.0.0.1:8806";
const resource = `${origin}/mcp`;
const callback = `${origin}/oauth-test-callback`;
const scope = "sales:read";
const fixture = env as Env & { TEST_MIGRATIONS: D1Migration[] };
let admin: { userId: string; cookie: string; token: string; orgId: string };
let clientId: string;

function send(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Host", "127.0.0.1:8806");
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

it("advertises paginated reads, summaries, and the idempotent order write", async () => {
  const response = await sendMcpRequest(1, "tools/list");
  expect(response.status).toBe(200);
  const { result } = await response.json<{ result: { tools: { name: string; annotations: unknown }[] } }>();
  expect(result.tools.map(tool => tool.name).sort()).toEqual([
    "add_policy_document", "add_to_draft", "answer_business_question", "approve_report", "bulk_import_orders", "clear_draft", "compare_designs", "create_order", "describe_schema", "find_products", "generate_sales_report", "get_company_settings", "get_import_status", "get_my_plan", "get_report_status",
    "get_sales_summary", "index_product_description", "invite_member", "list_company_members", "list_my_companies", "list_orders", "list_recent_events", "open_order_form", "open_plan_checkout", "remove_member",
    "search_sales_policy", "show_sales_kpis", "start_sales_report", "submit_draft", "update_company_playbook", "update_company_settings", "view_draft",
  ]);
  for (const tool of result.tools) {
    const destructive = ["add_policy_document", "clear_draft", "index_product_description", "remove_member", "update_company_playbook"].includes(tool.name);
    const mutation = destructive || ["add_to_draft", "approve_report", "bulk_import_orders", "create_order", "generate_sales_report", "invite_member", "open_plan_checkout", "start_sales_report", "submit_draft", "update_company_settings"].includes(tool.name);
    const expected = { readOnlyHint: !mutation, destructiveHint: destructive };
    expect(tool.annotations).toMatchObject(expected);
  }
});

it("isolates one user's drafts across two companies and preserves an unsaved draft", async () => {
  const account = await createAccount("Two-company draft fixture");
  const userId = account.result.user?.id;
  const otherOrg = `draft-company-${crypto.randomUUID()}`;
  await env.AUTH_DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)")
    .bind(otherOrg, "Second company", otherOrg, Date.now()).run();
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)")
    .bind(crypto.randomUUID(), otherOrg, userId, Date.now()).run();
  const writeScope = "sales:read sales:write";
  const first = await tokenFor(account, `personal-${userId}`, writeScope);
  const otherSession = await post("/api/auth/sign-in/email", { email: account.email, password: account.password });
  const cookie = otherSession.headers.get("Set-Cookie")?.split(";")[0];
  if (!cookie) throw new Error("Second session did not issue a cookie");
  const second = await tokenFor({ cookie }, otherOrg, writeScope);

  const initial = await callTool<{ draft: { reference: string } }>("add_to_draft", { items: [{ productId: "P001", quantity: 1 }] }, first);
  expect(initial.structuredContent.draft.reference).toMatch(/^DRAFT-/);
  const updated = await callTool<{ draft: { items: unknown[] } }>("add_to_draft", { items: [{ productId: "P001", quantity: 2 }] }, first);
  expect(updated.structuredContent.draft.items).toEqual([{ productId: "P001", quantity: 3 }]);
  expect((await callTool("view_draft", {}, second)).structuredContent).toEqual({ draft: null });
  expect((await callTool("submit_draft", {}, first)).isError).toBe(true);
  expect((await callTool("view_draft", {}, first)).structuredContent).toMatchObject({ draft: { reference: initial.structuredContent.draft.reference } });
  const pending = await callTool<{ confirmationRequired: boolean; confirmationToken: string }>("clear_draft", {}, first);
  expect(pending.structuredContent.confirmationRequired).toBe(true);
  const confirmation = { token: pending.structuredContent.confirmationToken, phrase: "CLEAR" };
  expect((await callTool("clear_draft", { confirmation }, second)).isError).toBe(true);
  expect((await callTool("clear_draft", { confirmation }, first)).structuredContent).toEqual({ cleared: true });
  expect((await callTool("view_draft", {}, first)).structuredContent).toEqual({ draft: null });
}, 30_000);

it("allows twenty writes and returns a retry time for the next write", async () => {
  const account = await createAccount("Rate limit fixture");
  const writer = await tokenFor(account, `personal-${account.result.user?.id}`, "sales:read sales:write");
  const responses = await Promise.all(Array.from({ length: 21 }, (_, id) => sendMcpRequest(id + 30, "tools/call",
    { name: "clear_draft", arguments: {} }, "clear_draft", writer)));
  expect(responses.filter(response => response.status === 200)).toHaveLength(20);
  const limited = responses.find(response => response.status === 429);
  expect(Number(limited?.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect((await sendMcpRequest(100, "tools/list", {}, undefined, writer)).status).toBe(200);
}, 35_000);

it("refuses oversized tool requests before dispatch and keeps argument text out of audit logs", async () => {
  const rejected = await sendMcpRequest(1, "tools/call", { name: "answer_business_question", arguments: { query: "x".repeat(70_000) } }, "answer_business_question");
  expect(rejected.status).toBe(413);
  const marker = "fixture-private-text-never-log";
  const audit = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    const result = await callTool("view_draft", { privateText: marker });
    expect(result.isError).toBe(true);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ event: "stockroom.mcp", tool: "view_draft", outcome: "rejected" }));
    expect(JSON.stringify(audit.mock.calls)).not.toContain(marker);
  } finally { audit.mockRestore(); }
});

it("accepts a current token for this audience and rejects an otherwise equivalent token for another audience", async () => {
  const auth = createAuth({ origin, db: env.AUTH_DB, secret: "fixed-test-fixture-secret-for-vitest-only-2026" });
  const data = await env.AUTH_DB.prepare("SELECT id FROM session WHERE userId = ? AND activeOrganizationId = ?")
    .bind(admin.userId, admin.orgId).first<{ id: string }>();
  if (!data) throw new Error("Expected a test session to issue the fixture JWT.");
  const context = { context: await auth.$context } as Parameters<typeof signJWT>[0];
  const tokenForAudience = (aud: string) => signJWT(context, { header: { typ: "at+jwt" }, payload: {
    iss: issuerFor(origin), aud, sub: admin.userId, org_id: admin.orgId, sid: data.id,
    client_id: clientId, scope: "sales:read", exp: Math.floor(Date.now() / 1000) + 60,
  } });
  expect((await sendMcpRequest(1, "tools/list", {}, undefined, await tokenForAudience(resource))).status).toBe(200);
  expect((await sendMcpRequest(2, "tools/list", {}, undefined, await tokenForAudience(`${origin}/other-resource`))).status).toBe(401);
});

it("refuses Stripe checkout to a member without the current admin role", async () => {
  const account = await createAccount("Billing role fixture");
  const userId = account.result.user?.id;
  const orgId = `personal-${userId}`;
  const token = await tokenFor(account, orgId, "sales:read sales:write");
  await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(userId, orgId).run();
  const response = await callTool("open_plan_checkout", { plan: "team" }, token);
  expect(response.isError).toBe(true);
  expect(response.content[0]?.text).toMatch(/admin/);
});

it("links the order widgets to read-only tools and serves self-contained views", async () => {
  const reply = await sendMcpRequest(1, "tools/list");
  const { result } = await reply.json<{ result: { tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] } }>();
  for (const [name, uri] of Object.entries({
    list_orders: "ui://stockroom/orders.html",
    get_sales_summary: "ui://stockroom/sales.html",
    open_order_form: "ui://stockroom/order-form.html",
    show_sales_kpis: "ui://stockroom/sales-kpis.html",
    get_my_plan: "ui://stockroom/plan.html",
  })) {
    expect(result.tools.find(tool => tool.name === name)?._meta?.ui?.resourceUri).toBe(uri);
    const resource = await sendMcpRequest(1, "resources/read", { uri }, uri);
    const payload = await resource.json<{ result: { contents: { mimeType: string; text: string }[] } }>();
    expect(payload.result.contents[0].mimeType).toBe("text/html;profile=mcp-app");
    expect(payload.result.contents[0].text).toContain('<div id="root"></div><script>');
  }
});

it("invites and removes a member through the organization APIs", async () => {
  const manager = await createAccount("Company Manager");
  const recipient = await createAccount("Invited Employee");
  const outsider = await createAccount("Outside Employee");
  const orgId = `personal-${manager.result.user?.id}`;
  const writer = await tokenFor(manager, orgId, "sales:read sales:write");

  const result = await callTool<{ invitationUrl: string }>("invite_member", { email: recipient.email }, writer);
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  const invitationId = new URL(result.structuredContent.invitationUrl).searchParams.get("id");
  expect(invitationId).toBeTruthy();
  expect((await post("/invite", { invitationId }, outsider.cookie)).status).toBe(403);
  const accepted = await post("/invite", { invitationId }, recipient.cookie);
  expect(accepted.status, await accepted.clone().text()).toBe(200);

  // A fresh session chooses the invited company through the normal OAuth flow.
  const matchingMember = await env.AUTH_DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(recipient.result.user?.id, orgId).first<string>("role");
  expect(matchingMember).toBe("member");
  const confirmationCall = await sendMcpRequest(1, "tools/call", { name: "remove_member", arguments: { email: recipient.email } }, "remove_member", writer, { elicitation: { form: {} } });
  const { result: pending } = await confirmationCall.json<{ result: { resultType: string; requestState: string } }>();
  expect(pending.resultType).toBe("input_required");
  const confirmReply = await sendMcpRequest(2, "tools/call", { name: "remove_member", arguments: { email: recipient.email },
    requestState: pending.requestState, inputResponses: { "confirm-action": { action: "accept", content: { phrase: "REMOVE" } } },
  }, "remove_member", writer, { elicitation: { form: {} } });
  const { result: removed } = await confirmReply.json<{ result: { isError?: boolean; content: { text: string }[]; structuredContent: { removed: boolean } } }>();
  expect(removed.isError, removed.content[0]?.text).toBeUndefined();
  expect(removed.structuredContent.removed).toBe(true);
  const membership = await env.AUTH_DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(recipient.result.user?.id, orgId).first<string>("role");
  expect(membership).toBeNull();
});

it("rejects caller-supplied SQL and tenant IDs and validates the reporting period", async () => {
  for (const extra of [{ sql: "SELECT 1" }, { orgId: "another-company" }]) {
    const result = await callTool("answer_business_question", { question: "monthly_revenue", ...extra });
    expect(result.isError).toBe(true);
  }
  const backwards = await callTool("answer_business_question", {
    question: "monthly_revenue", from: "2026-11-01", to: "2026-01-01",
  });
  expect(backwards).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("start date") }] });
});

it("challenges a read-only client for write access before it can submit an order", async () => {
  const order = {
    customerId: "C001", soldOn: "2026-12-07", reference: "PO-1",
    items: [{ productId: "P001", quantity: 1 }, { productId: "P001", quantity: 2 }],
  };
  const denied = await sendMcpRequest(1, "tools/call", { name: "create_order", arguments: order }, "create_order");
  expect(denied.status).toBe(403);
  const challenge = denied.headers.get("WWW-Authenticate");
  expect(challenge).toContain('error="insufficient_scope"');
  expect(challenge).toContain('scope="sales:write"');
  expect(challenge).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);

  const upgraded = await startAuthorization(admin.cookie, callback, `${scope} sales:write offline_access`);
  const consent = redirect(upgraded.response, "Authorize sales writes");
  expect(consent.pathname).toBe("/consent");
  const page = await send(consent.pathname + consent.search, { headers: { Cookie: admin.cookie } });
  expect(await page.text()).toContain("read sales and create orders");
  const token = await finishAuthorization(admin.cookie, consent, upgraded.verifier, upgraded.state);
  expect(token.refresh_token).toBeTruthy();
  const result = await callTool("create_order", order, token.access_token);
  expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("Include each product once") }] });
});

it("challenges unauthenticated MCP requests and exposes the two discovery documents", async () => {
  const response = await sendMcpRequest(1, "tools/list", {}, undefined, null);
  expect(response.status).toBe(401);
  expect(response.headers.get("WWW-Authenticate")).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
  expect(response.headers.get("WWW-Authenticate")).toContain(`scope="${scope}"`);
  const metadata = await send("/.well-known/oauth-protected-resource/mcp");
  expect(await metadata.json()).toMatchObject({
    resource, authorization_servers: [`${origin}/api/auth`], scopes_supported: [scope, "sales:write"],
  });

  const discovery = await send("/.well-known/oauth-authorization-server/api/auth");
  expect(await discovery.json()).toMatchObject({
    issuer: `${origin}/api/auth`, authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
    token_endpoint: `${origin}/api/auth/oauth2/token`, code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
    scopes_supported: [scope, "sales:write", "offline_access"],
  });
  const invalid = await sendMcpRequest(1, "tools/list", {}, undefined, "invalid-token");
  expect(invalid.status).toBe(401);
});

it("rejects unapproved callbacks and foreign browser origins", async () => {
  const registration = await registerClient("https://example.com/unapproved-callback");
  expect(registration.status).toBe(400);

  const authorization = await startAuthorization(admin.cookie, `${callback}?unexpected=value`);
  const errorLocation = authorization.response.headers.get("Location");
  if (errorLocation) {
    const errorPage = new URL(errorLocation, origin);
    expect(errorPage.origin).toBe(origin);
    expect(errorPage.pathname).not.toBe("/oauth-test-callback");
  } else {
    expect(authorization.response.status).toBeGreaterThanOrEqual(400);
  }

  const foreignBrowser = await send("/mcp", {
    method: "POST",
    headers: { Origin: "https://example.com", Authorization: `Bearer ${admin.token}` },
  });
  expect(foreignBrowser.status).toBe(403);
});

it("checks current company membership and role for an existing token", async () => {
  const member = await createAccount("Stockroom Member");
  const memberId = member.result.user?.id;
  if (!memberId) throw new Error("Sign up did not create the test member");
  const membershipId = crypto.randomUUID();
  await env.AUTH_DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt)
    VALUES (?, ?, ?, 'member', ?)`)
    .bind(membershipId, admin.orgId, memberId, new Date().toISOString()).run();
  const memberToken = await tokenFor(member, admin.orgId);
  const denied = await callTool("list_company_members", {}, memberToken);
  expect(denied).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("403 Forbidden") }] });
  const adminList = await callTool<{ members: { name: string; role: string }[] }>("list_company_members", {});
  expect(adminList.structuredContent.members).toEqual(expect.arrayContaining([
    { name: "Stockroom Admin", role: "admin" }, { name: "Stockroom Member", role: "member" },
  ]));

  await env.AUTH_DB.prepare(`UPDATE member SET role = 'admin' WHERE id = ?`).bind(membershipId).run();
  expect((await callTool("list_company_members", {}, memberToken)).isError).toBeUndefined();
  await env.AUTH_DB.prepare(`DELETE FROM member WHERE id = ?`).bind(membershipId).run();
  expect((await sendMcpRequest(1, "tools/list", {}, undefined, memberToken)).status).toBe(403);
});

it("continues signup from the client and allows only members to select a company", async () => {
  const authorization = await startAuthorization(undefined, callback, `${scope} offline_access`);
  const login = redirect(authorization.response, "Anonymous authorize");
  expect(login.pathname).toBe("/sign-in");
  expect((await send(login.pathname + login.search)).status).toBe(200);

  const account = await createAccount("Outside Company", login.search.slice(1));
  const company = oauthRedirect(account.result, "Sign up");
  expect(company.pathname).toBe("/select-company");
  const wrongCompany = await post("/select-company", { company: admin.orgId, oauth_query: company.search.slice(1) }, account.cookie);
  expect(wrongCompany.status).toBe(403);

  const ownCompany = await env.AUTH_DB.prepare(`SELECT 'personal-' || u.id AS id FROM user u WHERE u.name = 'Outside Company'`)
    .first<string>("id");
  if (!ownCompany) throw new Error("The new user has no personal company");
  const consent = await chooseCompany(account.cookie, company, ownCompany);
  const token = await finishAuthorization(account.cookie, consent, authorization.verifier, authorization.state);
  const ownMembers = await callTool("list_company_members", {}, token.access_token);
  expect(ownMembers.structuredContent).toMatchObject({ members: [{ name: "Outside Company", role: "admin" }] });

  if (!token.refresh_token) throw new Error("Offline access did not issue a refresh token");
  const refreshed = await exchangeToken({ grant_type: "refresh_token", refresh_token: token.refresh_token });
  expect(refreshed.status).toBe(200);
  const { access_token: refreshedToken } = await refreshed.json<{ access_token: string }>();
  expect((await sendMcpRequest(1, "tools/list", {}, undefined, refreshedToken)).status).toBe(200);

  const signedOut = await post("/api/auth/sign-out", {}, account.cookie);
  expect(signedOut.status).toBe(200);
  expect((await sendMcpRequest(1, "tools/list", {}, undefined, refreshedToken)).status).toBe(401);
});
