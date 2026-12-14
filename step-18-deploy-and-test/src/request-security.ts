import { tenantKey, type TenantContext } from "./tenant";

const maxMcpBytes = 65_536;

export async function boundedMcpRequest(request: Request) {
  if (request.method !== "POST" || !request.body) return request;
  const rejection = () => Response.json({ error: "input_too_large", message: "Send an MCP request of at most 64 KiB." }, {
    status: 413, headers: { "Cache-Control": "no-store" },
  });
  const length = Number(request.headers.get("Content-Length") ?? "0");
  if (length > maxMcpBytes) return rejection();
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxMcpBytes);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.byteLength > maxMcpBytes) {
      await reader.cancel();
      return rejection();
    }
    bytes.set(value, offset);
    offset += value.byteLength;
  }
  return new Request(request, { body: bytes.subarray(0, offset) });
}

export function auditTool(tenant: TenantContext, method: string, requestedName: string, started: number, status: number, outcome: string) {
  const name = method === "tools/call" && /^[a-z][a-z0-9_]{0,79}$/.test(requestedName) ? requestedName : method;
  console.info({
    event: "stockroom.mcp", tenant: tenantKey(tenant), user: tenant.userId, tool: name,
    request_id: crypto.randomUUID(), time: new Date().toISOString(), elapsed_ms: Math.max(0, Date.now() - started), status, outcome,
  });
}

export async function toolOutcome(response: Response) {
  if (response.status >= 400) return "rejected";
  if (!response.headers.get("Content-Type")?.startsWith("application/json")) return "responded";
  const body = await response.clone().json<{ error?: unknown; result?: { isError?: boolean; resultType?: string; structuredContent?: { confirmationRequired?: boolean } } }>().catch(() => null);
  if (body?.error || body?.result?.isError) return "rejected";
  if (body?.result?.resultType === "input_required" || body?.result?.structuredContent?.confirmationRequired === true) return "awaiting_confirmation";
  return "responded";
}
