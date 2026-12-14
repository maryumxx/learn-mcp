import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createOutput } from "./order-ui-data";
import { confirmableOutput, confirmationField, type ConfirmAction } from "./confirmation";
import { saveOrder } from "./order-tools";
import { failure, readOnly, success } from "./sales-tools";
import type { TenantContext } from "./tenant";
import type { ForTenant } from "./tenant-db";
import { draftPatch, draftShape, type UserState } from "./user-state";

export const draftWriteTools = ["add_to_draft", "clear_draft", "submit_draft"] as const;
const draftOutput = z.object({ draft: draftShape.nullable() });
const mutation = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const noInput = z.strictObject({});

export function registerDraftTools(server: McpServer, state: DurableObjectStub<UserState>, tenant: TenantContext, forTenant: ForTenant, canWrite: boolean, confirm: ConfirmAction) {
  const deny = () => failure("403 Forbidden. Draft edits require sales:write access.");
  server.registerTool(draftWriteTools[0], {
    title: "Add to your draft order",
    description: "Set order details or add product quantities to your personal draft. Repeat a product to increase its quantity.",
    inputSchema: draftPatch, outputSchema: draftOutput, annotations: mutation,
  }, async input => {
    if (!canWrite) return deny();
    const result = await state.addToDraft(input);
    if (result.error) return failure(result.error);
    return success("Updated your draft order.", { draft: result.draft });
  });

  server.registerTool("view_draft", {
    title: "View your current draft",
    description: "Show your draft order in this company, including details still needed before submission.",
    inputSchema: noInput, outputSchema: draftOutput, annotations: readOnly,
  }, async () => {
    const draft = await state.viewDraft();
    return success(draft ? "Found your current draft." : "You have no current draft.", { draft });
  });

  server.registerTool(draftWriteTools[1], {
    title: "Clear your order draft",
    description: "Discard the current draft in this company. Saved orders are unaffected.",
    inputSchema: noInput.extend({ confirmation: confirmationField }), outputSchema: confirmableOutput(z.object({ cleared: z.literal(true) })),
    annotations: { ...mutation, destructiveHint: true, idempotentHint: true },
  }, async ({ confirmation }, ctx) => {
    if (!canWrite) return deny();
    const draft = await state.viewDraft();
    const approval = await confirm(ctx, { tool: draftWriteTools[1], args: { draft },
      summary: draft ? `Discard draft order ${draft.reference}?` : "Clear the current draft slot?", phrase: "CLEAR" }, confirmation);
    if (approval) return approval;
    if (!await state.clearDraft(draft)) return failure("The draft changed or is being submitted. Check it before clearing again.");
    return success("Cleared your draft order.", { cleared: true as const });
  });

  server.registerTool(draftWriteTools[2], {
    title: "Submit your order draft",
    description: "Save your validated draft as a sales order. Review the draft before submitting it.",
    inputSchema: noInput, outputSchema: createOutput, annotations: mutation,
  }, async () => {
    if (!canWrite) return deny();
    const started = await state.startSubmission();
    if (started.error) return failure(started.error);
    let order: z.infer<typeof createOutput>;
    try {
      order = await saveOrder(forTenant, tenant, started.order);
    } catch {
      await state.finishSubmission(started.lockId, false).catch(() => undefined);
      return failure("Could not confirm the order. Check your draft and retry it with the original reference.");
    }
    const cleared = await state.finishSubmission(started.lockId, true).then(() => true, () => false);
    return success(cleared ? "Saved the order and cleared your draft." : "Saved the order. Draft cleanup is pending.", order);
  });
}
