# Step 00 readiness notes

**Fork** [maryumxx/learn-mcp](https://github.com/maryumxx/learn-mcp)

I used PowerShell and Codex in my local clone. The table records the checks Codex ran or reviewed with me.

## Verified tool versions

| Tool | Version |
| --- | --- |
| Node.js | `24.18.0` |
| npm | `11.16.0` |
| Git | `2.54.0.windows.1` |
| Wrangler (`npx`) | `4.170.0` |

## Readiness checks

| Check | Result | What I read |
| --- | --- | --- |
| 1. Git and GitHub | The local clone is on `main`. Both `origin` URLs point to `maryumxx/learn-mcp`. I still need to review this file, commit and push it, and verify that `step-00-done` points to that commit on GitHub. | [Step 00 Git check](README.md#1-git-and-github) |
| 2. The terminal | Codex verified all four versions in PowerShell. Wrangler ran through `npx` after I approved the download. `STOCKROOM_ENV` printed `dev` in the PowerShell process that set it and was empty in a fresh process. | [Step 00 terminal check](README.md#2-the-terminal) |
| 3. Reading TypeScript | Codex traced `checkStock` by inspection. A fractional quantity fails validation before `fetch`. The function awaits the HTTP response and returns an error result containing the status if the service responds with `404`. | [Step 00 TypeScript check](README.md#3-reading-typescript) |
| 4. HTTP, JSON and APIs | The GitHub API request returned `HTTP/1.1 200 OK` with `Content-Type: application/json; charset=utf-8` and `default_branch` set to `main`. GitHub documents `404` for a missing repository. | [Step 00 HTTP check](README.md#4-http-json-and-apis), [GitHub REST API docs](https://docs.github.com/en/rest/repos/repos#get-a-repository) |
| 5. SQL basics | Codex ran the sample query in an in-memory database and confirmed `Karachi Foods` with `sales` of `500`. The join matches the foreign key `orders.customer_id` to the primary key `customers.id`. The `WHERE` filter excludes the order for Lahore Traders before grouping. | [Step 00 SQL check](README.md#5-sql-basics) |
| 6. Keeping secrets safe | `git check-ignore -v` confirmed that `.gitignore` covers `.dev.vars` at the root and in the step folder. For a Worker, use `.dev.vars` for the local `NEON_URL` and `npx wrangler secret put NEON_URL` for the deployed secret. Revoke or rotate an exposed credential immediately. | [Step 00 secrets check](README.md#6-keeping-secrets-safe), [Cloudflare Workers secrets docs](https://developers.cloudflare.com/workers/configuration/secrets/) |
| 7. Working with a coding agent | I opened the clone in Codex, set the Git limits, and approved the setup plan and the Wrangler download. Codex used `build-mcp-server` to identify a remote MCP server over Streamable HTTP for Claude and ChatGPT. This chat has workspace write access and restricted shell network access. Codex used GitHub’s public API for the HTTP check. | [Step 00 coding-agent check](README.md#7-working-with-claude-in-a-claude-project), [bundled skill](../.claude/skills/build-mcp-server/SKILL.md), [Claude remote connector docs](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) |

## Reflection

- **Learned** — I learned to check the push URL for `origin` so I know my changes will go to my own fork.
- **Hard** — Wrangler wasn’t on `PATH`. I approved the `npx` download, and Codex verified version `4.170.0` in PowerShell.
- **Next on my own** — I’ll follow the [Step 01 guide](../step-01-hello-world/README.md) to learn how to list and call MCP tools locally with the Inspector.
