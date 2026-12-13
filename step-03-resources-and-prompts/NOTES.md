[Live MCP endpoint](https://learn-mcp-step-03.maryumxx-mcp-bootcamp.workers.dev/mcp)

# Step 03 notes

## Tools, resources and prompts

| Feature | Who uses it and why |
| --- | --- |
| `list_notes` and `get_note` | The model calls these tools when it needs to find or read a note during a conversation. |
| `create_note` and `delete_note` | The model calls these tools to save a note or to delete one after the user confirms its ID. |
| `note://{id}` | The host app or user chooses a saved note to attach as context. The resource uses the same KV record as `get_note`. The list includes titles and URIs and returns 25 entries per page. |
| `summarize_notes` | The user selects a reusable request for the past seven days. The optional tag filters the notes, and the prompt tells the model to use attached resources or fetch the text with the tools. |

The four tools and the note resource can stay where they are. The host can attach a resource directly, and the model can still read a note through a tool when it needs to. If the weekly summary grows into a longer procedure, it could become a skill in Step 10.

A prompt depends on the client exposing a way for the user to select it. A skill lets a compatible model discover a procedure and load its instructions when the task calls for them. That avoids depending on a prompt picker. An MCP host still needs support for skills discovery and loading. [MCP prompts](https://modelcontextprotocol.io/specification/2026-07-28/server/prompts) · [Skills over MCP](https://agentfactory.panaversity.org/building-ai-workers/mcp-apps/skills-that-travel-with-the-server/)

## Verification

- `npm run typecheck` passed and all seven tests passed in the local Workers runtime. The tests cover the existing tools, resource template discovery, paginated resource listing, reading notes saved before tags, deletion, and prompt arguments.
- A separate HTTP check received `notifications/resources/list_changed` over `subscriptions/listen` after creating and deleting a fictional note. The note appeared in the resource list and its text matched the stored body. Reading the same URI after deletion returned a resource-not-found error. The weekly prompt returned instructions with the requested tag.
- A list-change notification reaches matching listeners with an open stream on the same running handler. A client can call `resources/list` again whenever it needs a fresh view. [Cloudflare handler notifications](https://developers.cloudflare.com/agents/model-context-protocol/apis/handler-api/#publish-list-and-resource-changes)
- The Cloudflare Worker `learn-mcp-step-03` is deployed in the Panaversity MCP Bootcamp account with `learn-mcp-step-03-notes` bound as `NOTES`. Deploy from this step folder with `npm run deploy -- --profile panaversity-mcp-bootcamp`. The local development endpoint is `http://127.0.0.1:8789/mcp`.
- Live HTTPS verification discovered all four tools and the `note://{id}` template, read back a fictional note as a resource, and retrieved the weekly prompt with and without its tag. After deletion, `resources/read` returned a resource-not-found error and the cached resource list dropped the URI after about 31 seconds. [How Cloudflare KV propagates changes](https://developers.cloudflare.com/kv/concepts/how-kv-works/#consistency)
- On 13 December 2026 Claude listed the notes through the step 3 server. See [claude.png](claude.png).
- The MCP Inspector read the "Week check" note as a resource ([inspector-resource.webp](inspector-resource.webp)) and ran the `summarize_notes` prompt ([inspector-prompt.webp](inspector-prompt.webp)).
- On 13 December 2026 ChatGPT listed the notes and showed the text of "Week check" through the step 3 server. See [chatgpt.png](chatgpt.png).

## Reflection

- i already knew how to call a connector but i learned that a saved note can also be opened as a resource and theres a prompt for summarizing the weeks notes
- What was hard: I couldn't find where to attach a note in Claude, so I used the MCP Inspector to open the resource and run the prompt.
- Next I want to learn when to use a tool, a resource or a prompt.
