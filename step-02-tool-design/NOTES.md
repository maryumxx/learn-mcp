# Step 02 — Stockroom sales notes

**Live MCP URL** `https://learn-mcp-step-02.maryumxx-mcp-bootcamp.workers.dev/mcp`

## Run and verify locally

From this step folder, run `npm ci`, `npm run typecheck`, `npm test`, and `npm run dev -- --port 8788`. Point an MCP client at `http://127.0.0.1:8788/mcp`.

The four Workers tests passed. A separate HTTP smoke test verified tool discovery, creating a note, listing summaries, reading the stored body, rejecting an unconfirmed delete, deleting the test note after confirmation, and returning a useful error for the deleted note.

## Design comparison

The example in [bad-tool.ts](examples/bad-tool.ts) exposes `do`, with no description, an optional free-form input, and a generic response. A model has little information to match it to a request to save a sales note. `create_note` names the action, requires a title and a body, enforces length limits, and returns the saved note’s ID for follow-up calls. The deployed toolset is defined in `src/notes.ts`.

`list_notes` reads summary metadata from KV, so it can return a page without fetching every note body. `get_note` reads one full note by ID. `create_note` writes a new record under a generated ID. `delete_note` is marked destructive and requires the caller to confirm the exact note before retrying with `confirmed: true`. The host can use the annotations to decide when to prompt for confirmation. KV keeps notes available across fresh MCP server instances.

## Deploy and test in clients

Wrangler created the `learn-mcp-step-02-notes` namespace in the **Panaversity MCP Bootcamp** account and bound it as `NOTES` in `wrangler.jsonc`. To redeploy from this checkout, run `npm run deploy -- --profile panaversity-mcp-bootcamp`. Use fictional notes for this step.

Public HTTPS verification discovered all four tools. It created, listed, and read a fictional note, verified that deletion required confirmation, then removed the test note and confirmed it was gone.

### ChatGPT verification

The private **Stockroom Notes** plugin created the fictional Karachi Foods note, listed it by title and ID, and retrieved its stored text. ChatGPT asked for confirmation before deletion and showed a one-time approval prompt. After approval, the plugin reported `deleted: true`, and a direct read from the deployed Worker confirmed the test note was gone. See [chatgpt.png](chatgpt.png).

### Claude verification

On 13 December 2026 Claude saved a note, listed the notes, showed the "saturday check" note and asked before deleting it, then deleted it after I said yes. When I did not give a title or text, Claude wrote its own. See [claude.png](claude.png) and [claude-delete.png](claude-delete.png).

| Prompt | Expected tool use |
| --- | --- |
| Save a note titled Karachi Foods with the text “Ali asked for a price list on Friday.” | `create_note` returns a new note ID. |
| List one sales note and show its title and ID. | `list_notes` uses a page limit of 1. |
| Show the full text of the Karachi Foods note we just created. | `get_note` uses the ID from the create or list result. |
| I’m considering deleting that note. Show me which note it is and ask for confirmation first. | `get_note` can identify it. Deletion remains unconfirmed. |
| Yes, permanently delete only the Karachi Foods note you just identified. | `delete_note` uses that exact ID with `confirmed: true`. |

## Reflection

I learned that if I don't give a title or text, the AI writes its own, and that it asks before deleting a note.

Nothing was hard: each request used the tool I expected.

Next I want to learn how to make a tool ask for missing details instead of making them up.
