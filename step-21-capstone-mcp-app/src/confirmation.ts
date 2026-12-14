import { acceptedContent, inputRequired, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { failure, success } from "./tool-results";
import type { TenantContext } from "./tenant";
import type { UserState } from "./user-state";

const lifetime = 5 * 60_000;
const encoder = new TextEncoder();
const tokenSchema = z.string().regex(/^\d{13}\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
const consentWord = z.string().trim().min(1).max(100);
const form = z.object({ phrase: consentWord });
const formKey = "confirm-action";
const formClient = z.looseObject({
  "io.modelcontextprotocol/protocolVersion": z.literal("2026-07-28"),
  "io.modelcontextprotocol/clientCapabilities": z.looseObject({ elicitation: z.looseObject({ form: z.object({}).optional(), url: z.object({}).optional() }) }),
});

export const confirmationField = z.object({ token: tokenSchema, phrase: consentWord }).strict().optional()
  .describe("For clients without a confirmation form, return the previously issued token and the phrase the user typed.");
type Fallback = z.infer<typeof confirmationField>;
const pending = z.object({ confirmationRequired: z.literal(true), confirmationToken: tokenSchema, phrase: consentWord, summary: z.string() });

export function confirmableOutput<Completed extends z.ZodType>(schema: Completed) {
  return z.union([schema, pending]);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([first], [second]) => first < second ? -1 : first === second ? 0 : 1)
      .map(([key, member]) => [key, canonical(member)]));
  }
  return value;
}

type Intent = { tool: string; args: Record<string, unknown>; summary: string; phrase: string };

export function actionConfirmation(secret: string | undefined, tenant: TenantContext, state: DurableObjectStub<UserState>) {
  return async (ctx: ServerContext, intent: Intent, fallback: Fallback) => {
    if (!secret || secret.length < 32 || secret === "replace-with-an-independent-random-secret") return failure("The Worker owner must configure the confirmation signing secret.");
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    const data = (expiry: string, nonce: string) => encoder.encode(JSON.stringify([
      "stockroom/confirmation/v1", tenant.orgId, tenant.userId, intent.tool, canonical(intent.args), expiry, nonce,
    ]));
    const wireToken = ctx.mcpReq.requestState<string>();
    const wireAnswers = ctx.mcpReq.inputResponses;
    const token = wireToken ?? fallback?.token;
    const phrase = fallback?.phrase ?? acceptedContent(wireAnswers, formKey, form)?.phrase;
    if (wireToken !== undefined || fallback || wireAnswers !== undefined) {
      const parsed = tokenSchema.safeParse(token);
      if (!parsed.success || intent.phrase !== phrase) return failure("Confirmation was declined, incomplete, or incorrect. Start the action again for a new confirmation.");
      const [expiry, nonce, signature] = parsed.data.split(".");
      if (Number(expiry) <= Date.now() || !await crypto.subtle.verify("HMAC", key, new Uint8Array(Buffer.from(signature, "base64url")), data(expiry, nonce))) {
        return failure("The confirmation expired or no longer matches this action. Start the action again.");
      }
      if (!await state.claimConfirmation(nonce, Number(expiry))) return failure("This confirmation has already been used. Start the action again if it is still needed.");
      return null;
    }

    const expiry = String(Date.now() + lifetime);
    const nonce = crypto.randomUUID();
    const signed = await crypto.subtle.sign("HMAC", key, data(expiry, nonce));
    const signedState = `${expiry}.${nonce}.${Buffer.from(signed).toString("base64url")}`;
    const client = formClient.safeParse(ctx.mcpReq.envelope);
    if (client.success) {
      const { form: formMode, url } = client.data["io.modelcontextprotocol/clientCapabilities"].elicitation;
      if (formMode || !url) return inputRequired({ requestState: signedState, inputRequests: {
        [formKey]: inputRequired.elicit({ message: `${intent.summary} Type ${intent.phrase} to confirm.`, requestedSchema: form }),
      } });
    }
    return success(`${intent.summary} Ask the user to type ${intent.phrase}. Call again only after they confirm.`, pending.parse({
      confirmationRequired: true, confirmationToken: signedState, phrase: intent.phrase, summary: intent.summary,
    }));
  };
}

export type ConfirmAction = ReturnType<typeof actionConfirmation>;
