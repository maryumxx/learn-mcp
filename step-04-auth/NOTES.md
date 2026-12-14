[Live MCP endpoint](https://learn-mcp-step-04.maryumxx-mcp-bootcamp.workers.dev/mcp)

# Step 04 authentication notes

## Run locally

From this folder, run `npm ci`. Copy `.dev.vars.example` to `.dev.vars` if needed and replace the placeholder with a unique random secret. Use `npx --no-install wrangler d1 migrations apply AUTH_DB --local --env local` to prepare the local database, then run `npm run dev -- --port 8790`. The local sign-in page is `http://127.0.0.1:8790/sign-in`.

The local Worker uses its own KV and D1 bindings. The local secret file is ignored by Git. The D1 migration generated from Better Auth 1.7.29 creates the auth tables. A second migration provisions a personal company and admin membership when an account is created.

## How access works

- Better Auth uses the authorization code flow with S256 PKCE. The resource metadata points MCP clients to the authorization server. The sign-in and consent pages pass Better Auth's signed authorization query back to the server. [Better Auth sign-in and consent](https://better-auth.com/docs/plugins/oauth-provider/sign-in-flow)
- The company chosen during authorization stays tied to that session. The Worker verifies the access token's signature, issuer, audience, expiry, and notes scope, then checks the live session and company membership on every MCP request. Signing out invalidates access through that session.
- Every notes tool and resource uses `org:<orgId>:user:<userId>:note:<noteId>` in KV. Both IDs come from verified identity. Resource results are private, and the server does not broadcast private note changes over its shared event stream.
- `list_company_members` uses the caller's current role from D1. It returns one page of names and roles for admins. Members get a clear forbidden response.
- Client registration uses DCR with allowlisted callbacks and exact redirect matching. The locally tested callback is loopback-only. The configured HTTPS callbacks are for Claude and ChatGPT. Better Auth provides CIMD through a separate plugin, which requires a Worker transport that safely fetches the metadata. CIMD and optional SSO are pending. [Better Auth CIMD guidance](https://better-auth.com/docs/plugins/mcp) · [ChatGPT callback requirements](https://developers.openai.com/plugins/build/auth)

## Local verification

- TypeScript and all 11 Workers tests passed. They cover client registration, sign-in, company selection, consent, token exchange and refresh, sign-out, notes isolation within and across companies, and role changes on an existing access token.
- Wrangler applied both migrations to local D1 and started the Worker. A separate loopback HTTP check confirmed the sign-in page, OAuth discovery, and the `401` challenge on `/mcp`.

## Cloudflare deployment

- The `learn-mcp-step-04` Worker is deployed in the Panaversity MCP Bootcamp account. Both migrations are applied to `learn-mcp-step-04-auth`. Notes are bound to the separate `learn-mcp-step-04-notes` KV namespace. Cloudflare stores the production auth secret as a Worker secret.
- Live HTTPS verification confirmed the protected resource metadata, authorization server metadata, public signing keys backed by D1, and the sign-in page. Missing and invalid bearer tokens both received `401` responses.
- The local Wrangler environment retains the original local D1 and KV bindings. The existing local test account is still present.
- The ChatGPT test passed according to the learner's result. The **Stockroom Private Notes** plugin saved and retrieved the fictional note **Friday test** with the text “Send a sample price list on Friday.”
- The Claude test passed on 13 December 2026: after sign-in, the `step 4` connector saved a **Friday test** note and listed it ([approval page](claude-signin.png), [notes](claude.png)).
- ChatGPT then listed the same account's notes, including the one saved in Claude, and showed its text ([screenshot](chatgpt.png)).
- [Project defence video](https://www.loom.com/share/afd2d6fd96b741b391627482377fcdde).
- My change: the notes list now shows 5 notes per page instead of 10.

## Reflection

- I learned that my notes follow my sign in, so a note saved in Claude also shows up in ChatGPT.
- What was hard: ChatGPT first used my step 3 connector, so I picked the step 4 plugin with @.
- Next I want to learn what an admin can do in a company that a member can't.
