export const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export function success<T extends Record<string, unknown>>(summary: string, data: T) {
  return { structuredContent: data, content: [{ type: "text" as const, text: `${summary}\n${JSON.stringify(data)}` }] };
}

export function failure(message: string) {
  return { isError: true as const, content: [{ type: "text" as const, text: message }] };
}
