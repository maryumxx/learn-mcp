import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { z } from "zod";
import { type AuthSettings, createAuth, inventoryWriteScope, stockroomName } from "./auth";
import { activeCompany, listCompanies, selectCompany } from "./company";

const selection = z.object({ company: z.string().min(1).max(128), oauth_query: z.string().max(8192) });
const invitationId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

function signInForm(invitation?: string) {
  return `<form>${invitation ? `<input type="hidden" name="invitationId" value="${escapeHtml(invitation)}">` : ""}
    <label>Email <input name="email" type="email" autocomplete="username" required></label>
    <label>Password <input name="password" type="password" autocomplete="current-password" minlength="12" required></label>
    <label>Name <input name="name" autocomplete="name"> (for a new account)</label>
    <button value="sign-in">Sign in</button><button value="sign-up">Create test account</button>
  </form>`;
}

function escapeHtml(value: string) {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return value.replace(/[&<>"']/g, character => entities[character]);
}

function page(title: string, content: string) {
  const nonce = crypto.randomUUID();
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${stockroomName}</title>
<style nonce="${nonce}">body{font:1rem system-ui;max-width:36rem;padding:1.5rem;margin:2rem auto;color:#14232c}label{display:block;margin:.9em 0}input,select,button{font:inherit;padding:.4em}button{margin:.3em .4em .3em 0}</style>
</head><body><main><h1>${title}</h1>${content}<p id="status" role="status"></p></main>
<script nonce="${nonce}">
  const form = document.querySelector('form');
  const status = document.querySelector('#status');
  const oauth_query = location.search.slice(1);
  async function post(path, body) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || result.error_description || 'The request failed. Try again.');
    return result;
  }
  form?.addEventListener('submit', async event => {
    event.preventDefault();
    const action = event.submitter.value;
    const fields = Object.fromEntries(new FormData(form));
    const buttons = form.querySelectorAll('button');
    for (const button of buttons) button.disabled = true;
    status.textContent = '';
    try {
      let result;
      if (action === 'sign-in' || action === 'sign-up') {
        const { name, email, password } = fields;
        const account = action === 'sign-up' ? { name, email, password } : { email, password };
        result = await post('/api/auth/' + action + '/email', { ...account, oauth_query: fields.invitationId ? undefined : oauth_query || undefined });
        if (fields.invitationId) { location.reload(); return; }
      } else if (action === 'accept-invitation') {
        await post('/invite', { invitationId: fields.invitationId });
        status.textContent = 'Invitation accepted. Reconnect in your MCP client to work in this company.';
        form.hidden = true;
        return;
      } else if (action === 'select') {
        await post('/select-company', { company: fields.company, oauth_query });
        result = await post('/api/auth/oauth2/continue', { postLogin: true, oauth_query });
      } else if (action === 'sign-out') {
        await post('/api/auth/sign-out', {});
        if (fields.invitationId) { location.reload(); return; }
        status.textContent = 'Signed out. Start a new connection in your MCP client to choose another company.';
        form.hidden = true;
        return;
      } else {
        result = await post('/api/auth/oauth2/consent', { accept: action === 'allow', oauth_query });
      }
      if (result.redirect && result.url) location.assign(result.url);
      else status.textContent = 'Signed in. Go back to your MCP client to connect.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  });
</script></body></html>`, { headers });
}

type Auth = ReturnType<typeof createAuth>;

export async function serveAuthPage(request: Request, auth: Auth, settings: AuthSettings) {
  const url = new URL(request.url);
  const signedQuery = url.search.slice(1);

  if (url.pathname === "/invite") {
    if (request.method === "POST") {
      if (request.headers.get("Origin") !== settings.origin) return new Response("Forbidden", { status: 403 });
      const input = z.strictObject({ invitationId }).safeParse(await request.json().catch(() => null));
      if (!input.success) return Response.json({ message: "Open the original invitation link." }, { status: 400 });
      try {
        await auth.api.acceptInvitation({ headers: request.headers, body: input.data });
        return Response.json({ accepted: true }, { headers: { "Cache-Control": "no-store" } });
      } catch {
        return Response.json({ message: "Invitation unavailable. Sign in with the invited address and check the link." }, { status: 403 });
      }
    }
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
    const invite = invitationId.safeParse(url.searchParams.get("id"));
    if (!invite.success) return new Response("Open the original invitation link.", { status: 400 });
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) return page("Sign in to join your company", signInForm(invite.data));
    return page("Join your company", `<form><input type="hidden" name="invitationId" value="${escapeHtml(invite.data)}">
      <p>Signed in as ${escapeHtml(session.user.email)}.</p><button value="accept-invitation">Accept invitation</button>
      <button value="sign-out">Sign out</button></form>`);
  }

  if (request.method === "POST" && url.pathname === "/select-company") {
    if (request.headers.get("Origin") !== settings.origin) return new Response("Forbidden", { status: 403 });
    const body = selection.safeParse(await request.json().catch(() => null));
    if (!body.success || !(await verifyOAuthQueryParams(body.data.oauth_query, settings.secret))) {
      return Response.json({ message: "Start a new connection in your MCP client." }, { status: 400 });
    }
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session || !(await selectCompany(settings.db, session.session.id, session.user.id, body.data.company))) {
      return Response.json({ message: "Company unavailable for this session. Sign out to choose a different company." }, { status: 403 });
    }
    return Response.json({ selected: true });
  }

  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
  if ((signedQuery || url.pathname !== "/sign-in") && !(await verifyOAuthQueryParams(signedQuery, settings.secret))) {
    return new Response("Start a new connection in your MCP client.", { status: 400 });
  }

  if (url.pathname === "/sign-in") {
    return page(`Sign in to ${stockroomName}`, signInForm());
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return new Response("Sign in from your MCP client.", { status: 401 });

  if (url.pathname === "/select-company") {
    const companies = await listCompanies(settings.db, session.user.id);
    const options = companies.map(company => `<option value="${escapeHtml(company.id)}">${escapeHtml(company.name)}</option>`).join("");
    return page("Choose a company", `<form><label>Company <select name="company" required>${options}</select></label>
      <button value="select">Continue</button><button value="sign-out" formnovalidate>Sign out</button></form>`);
  }

  const company = await activeCompany(settings.db, session.session.id, session.user.id);
  if (!company) return new Response("Select a company from your MCP client.", { status: 403 });
  const clientId = escapeHtml(url.searchParams.get("client_id") ?? "Unknown client");
  const callback = escapeHtml(url.searchParams.get("redirect_uri") ?? "");
  const scopes = (url.searchParams.get("scope") ?? "").split(" ");
  const permission = scopes.includes(inventoryWriteScope) ? "read inventory and manage reorder work" : "read inventory";
  return page("Authorize the connection", `<p>Allow this client to ${permission} for ${escapeHtml(company.name)}?</p>
    <p>Client ID <code>${clientId}</code></p><p>Redirect URL <code>${callback}</code></p>
    <form><button value="allow">Allow</button><button value="deny">Deny</button><button value="sign-out">Sign out</button></form>`);
}
