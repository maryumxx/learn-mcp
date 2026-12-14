import { env, exports } from "cloudflare:workers";
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { beforeAll, beforeEach, expect, it } from "vitest";

const protocolVersion = "2026-07-28";
const origin = "http://127.0.0.1:8790";
const resource = `${origin}/mcp`;
const callback = `${origin}/oauth-test-callback`;
const scope = "notes:access";
const fixture = env as Env & { TEST_MIGRATIONS: D1Migration[] };
let admin: { userId: string; cookie: string; token: string; orgId: string };
let clientId: string;

function send(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Host", "127.0.0.1:8790");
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
  const response = await post("/api/auth/sign-up/email", {
    name, email: `${crypto.randomUUID()}@example.test`, password: `test-${crypto.randomUUID()}`,
    oauth_query: signedQuery,
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.get("Set-Cookie")?.split(";")[0];
  if (!cookie) throw new Error("Sign up did not issue a session cookie");
  return { cookie, result: await response.json<{ url?: string; user?: { id: string } }>() };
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

async function tokenFor(user: { cookie: string }, orgId: string) {
  const authorization = await startAuthorization(user.cookie);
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

beforeEach(async () => {
  const { keys } = await env.NOTES.list({ prefix: "org:" });
  await Promise.all(keys.map(({ name }) => env.NOTES.delete(name)));
});

function sendMcpRequest(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  token: string | null = admin.token,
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
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

type NoteSummary = { id: string; title: string; createdAt: string; tag?: string };
type NoteResult = { note: NoteSummary & { body: string } };
type NotePage = { notes: NoteSummary[]; nextCursor: string | null };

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

it("advertises the notes and company tools with the expected annotations", async () => {
  const response = await sendMcpRequest(1, "tools/list");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    id: 1,
    result: { tools: [
      { name: "list_notes", annotations: { readOnlyHint: true, destructiveHint: false } },
      { name: "get_note", annotations: { readOnlyHint: true, destructiveHint: false } },
      { name: "create_note", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false } },
      { name: "delete_note", annotations: { readOnlyHint: false, destructiveHint: true } },
      { name: "list_company_members", annotations: { readOnlyHint: true, destructiveHint: false } },
    ] },
  });
});

it("stores and pages separate notes across MCP requests", async () => {
  const [karachi, lahore] = await Promise.all([
    callTool<NoteResult>("create_note", { title: "Karachi Foods", body: "Send a price list on Friday." }),
    callTool<NoteResult>("create_note", { title: "Lahore Traders", body: "Follow up about their order." }),
  ]);
  const karachiNote = karachi.structuredContent.note;
  const lahoreNote = lahore.structuredContent.note;
  expect(karachiNote.id).not.toBe(lahoreNote.id);
  expect(JSON.parse(karachi.content[1].text)).toEqual(karachi.structuredContent);

  const firstPage = (await callTool<NotePage>("list_notes", { limit: 1 })).structuredContent;
  expect(firstPage.notes).toHaveLength(1);
  expect(firstPage.nextCursor).toBeTypeOf("string");
  const secondPage = (await callTool<NotePage>("list_notes", {
    limit: 1,
    cursor: firstPage.nextCursor,
  })).structuredContent;
  expect(secondPage.notes).toHaveLength(1);
  const summaries = [...firstPage.notes, ...secondPage.notes];
  expect(summaries.map(note => note.id).sort()).toEqual([karachiNote.id, lahoreNote.id].sort());
  for (const summary of summaries) expect(summary).not.toHaveProperty("body");

  const saved = await callTool<NoteResult>("get_note", { id: karachiNote.id });
  expect(saved.structuredContent.note).toEqual(karachiNote);
});

it("requires confirmation to delete a note and reports a missing note afterward", async () => {
  const created = await callTool<NoteResult>("create_note", { title: "Draft", body: "Remove after review." });
  const { id } = created.structuredContent.note;

  const unconfirmed = await callTool("delete_note", { id });
  expect(unconfirmed).toMatchObject({
    isError: true,
    content: [{ type: "text", text: expect.stringContaining("confirm permanent deletion") }],
  });
  expect((await callTool<NoteResult>("get_note", { id })).structuredContent.note.id).toBe(id);

  const deleted = await callTool("delete_note", { id, confirmed: true });
  expect(deleted.structuredContent).toEqual({ id, deleted: true });
  const missing = await callTool("get_note", { id });
  expect(missing).toMatchObject({
    isError: true,
    content: [{ type: "text", text: expect.stringContaining("Call list_notes") }],
  });
});

it("rejects invalid inputs before writing a note", async () => {
  const response = await callTool("create_note", { title: "   ", body: "This should not be saved." });
  expect(response).toMatchObject({
    isError: true,
    content: [{ type: "text", text: expect.stringContaining("title") }],
  });
});

it("advertises the note template and reads the same tagged note as a tool and resource", async () => {
  const templates = await sendMcpRequest(1, "resources/templates/list");
  expect(await templates.json()).toMatchObject({
    result: { resourceTemplates: [{ uriTemplate: "note://{id}", mimeType: "text/plain" }] },
  });

  const created = await callTool<NoteResult>("create_note", {
    title: "Karachi Foods", body: "Send a price list on Friday.", tag: "follow-up",
  });
  const note = created.structuredContent.note;
  expect(note.tag).toBe("follow-up");
  const uri = `note://${note.id}`;

  const list = await sendMcpRequest(1, "resources/list");
  expect(await list.json()).toMatchObject({
    result: { resources: [{ uri, title: note.title, mimeType: "text/plain" }] },
  });
  const page = await callTool<NotePage>("list_notes", {});
  expect(page.structuredContent.notes).toMatchObject([{ id: note.id, tag: "follow-up" }]);

  const read = await sendMcpRequest(1, "resources/read", { uri }, uri);
  expect(await read.json()).toMatchObject({
    result: { contents: [{ uri, mimeType: "text/plain", text: note.body }] },
  });

  const deleted = await callTool("delete_note", { id: note.id, confirmed: true });
  expect(deleted.structuredContent).toEqual({ id: note.id, deleted: true });
  const afterDelete = await sendMcpRequest(1, "resources/list");
  expect(await afterDelete.json()).toMatchObject({ result: { resources: [] } });
  const missing = await sendMcpRequest(1, "resources/read", { uri }, uri);
  expect(await missing.json()).toMatchObject({ error: { code: -32602, data: { uri } } });
});

it("paginates resource URIs and can read notes saved without a tag", async () => {
  const summaries = Array.from({ length: 26 }, (_, index) => ({
    id: crypto.randomUUID(), title: `Note ${index}`, createdAt: new Date().toISOString(),
  }));
  await Promise.all(summaries.map(summary => env.NOTES.put(
    `org:${admin.orgId}:user:${admin.userId}:note:${summary.id}`,
    JSON.stringify({ ...summary, body: "Saved before tags." }), { metadata: summary },
  )));

  type ResourcePage = { result: { resources: { uri: string }[]; nextCursor?: string } };
  const list = await sendMcpRequest(1, "resources/list");
  const { resources, nextCursor } = (await list.json<ResourcePage>()).result;
  expect(resources).toHaveLength(25);
  expect(nextCursor).toBeTypeOf("string");
  const next = await sendMcpRequest(1, "resources/list", { cursor: nextCursor });
  const finalPage = (await next.json<ResourcePage>()).result;
  expect(finalPage.resources).toHaveLength(1);
  expect(finalPage.nextCursor).toBeUndefined();
  expect([...resources, ...finalPage.resources].map(resource => resource.uri).sort())
    .toEqual(summaries.map(summary => `note://${summary.id}`).sort());

  const uri = finalPage.resources[0].uri;
  const read = await sendMcpRequest(1, "resources/read", { uri }, uri);
  expect(await read.json()).toMatchObject({ result: { contents: [{ text: "Saved before tags." }] } });
});

it("offers a weekly prompt with optional tag filtering", async () => {
  const name = "summarize_notes";
  const list = await sendMcpRequest(1, "prompts/list");
  expect(await list.json()).toMatchObject({
    result: { prompts: [{ name, arguments: [{ name: "tag", required: false }] }] },
  });

  type PromptResponse = { result: { messages: { role: string; content: { text: string } }[] } };
  const tagged = await sendMcpRequest(1, "prompts/get", { name, arguments: { tag: "follow-up" } }, name);
  const [message] = (await tagged.json<PromptResponse>()).result.messages;
  expect(message.role).toBe("user");
  for (const instruction of ["past seven days", "`follow-up`", "list_notes", "get_note", "note://"]) {
    expect(message.content.text).toContain(instruction);
  }

  const untagged = await sendMcpRequest(1, "prompts/get", { name }, name);
  expect((await untagged.json<PromptResponse>()).result.messages[0].content.text).toContain("Include all tags.");

  const invalid = await sendMcpRequest(1, "prompts/get", { name, arguments: { tag: "two words" } }, name);
  expect(await invalid.json()).toMatchObject({ error: { code: -32602 } });
});

it("challenges unauthenticated MCP requests and exposes the two discovery documents", async () => {
  const response = await sendMcpRequest(1, "tools/list", {}, undefined, null);
  expect(response.status).toBe(401);
  expect(response.headers.get("WWW-Authenticate")).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
  const metadata = await send("/.well-known/oauth-protected-resource/mcp");
  expect(await metadata.json()).toMatchObject({
    resource, authorization_servers: [`${origin}/api/auth`], scopes_supported: [scope],
  });

  const discovery = await send("/.well-known/oauth-authorization-server/api/auth");
  expect(await discovery.json()).toMatchObject({
    issuer: `${origin}/api/auth`, authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
    token_endpoint: `${origin}/api/auth/oauth2/token`, code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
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

it("keeps notes private even between members of the same company and checks current roles", async () => {
  const member = await createAccount("Stockroom Member");
  const memberId = member.result.user?.id;
  if (!memberId) throw new Error("Sign up did not create the test member");
  const membershipId = crypto.randomUUID();
  await env.AUTH_DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt)
    VALUES (?, ?, ?, 'member', ?)`)
    .bind(membershipId, admin.orgId, memberId, new Date().toISOString()).run();
  const memberToken = await tokenFor(member, admin.orgId);
  const note = (await callTool<NoteResult>("create_note", { title: "Private", body: "Only the owner can read this." })).structuredContent.note;
  const uri = `note://${note.id}`;

  expect((await callTool<NotePage>("list_notes", {}, memberToken)).structuredContent.notes).toEqual([]);
  expect((await callTool("get_note", { id: note.id }, memberToken)).isError).toBe(true);
  expect((await callTool("delete_note", { id: note.id, confirmed: true }, memberToken)).isError).toBe(true);
  const hiddenList = await sendMcpRequest(1, "resources/list", {}, undefined, memberToken);
  expect(await hiddenList.json()).toMatchObject({ result: { resources: [], cacheScope: "private" } });
  const hiddenNote = await sendMcpRequest(1, "resources/read", { uri }, uri, memberToken);
  expect(await hiddenNote.json()).toMatchObject({ error: { code: -32602 } });
  expect((await callTool<NoteResult>("get_note", { id: note.id })).structuredContent.note).toEqual(note);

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
  const note = (await callTool<NoteResult>("create_note", { title: "Another company", body: "Private note." }))
    .structuredContent.note;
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
  expect((await callTool("get_note", { id: note.id }, token.access_token)).isError).toBe(true);

  if (!token.refresh_token) throw new Error("Offline access did not issue a refresh token");
  const refreshed = await exchangeToken({ grant_type: "refresh_token", refresh_token: token.refresh_token });
  expect(refreshed.status).toBe(200);
  const { access_token: refreshedToken } = await refreshed.json<{ access_token: string }>();
  expect((await sendMcpRequest(1, "tools/list", {}, undefined, refreshedToken)).status).toBe(200);

  const signedOut = await post("/api/auth/sign-out", {}, account.cookie);
  expect(signedOut.status).toBe(200);
  expect((await sendMcpRequest(1, "tools/list", {}, undefined, refreshedToken)).status).toBe(401);
});
