import type { ServerContext } from "@modelcontextprotocol/server";
import { expect, it, vi } from "vitest";
import { actionConfirmation } from "../../src/confirmation";
import { tenantContext } from "../../src/tenant";
import type { UserState } from "../../src/user-state";

it("binds confirmations to the action, company and user and rejects expired or reused requests", async () => {
  const tenant = tenantContext.parse({ orgId: "alpha", userId: "author", sessionId: "fixture", role: "admin", tier: "shared", databaseBinding: "HYPERDRIVE" });
  const used = new Set<string>();
  const claimConfirmation = vi.fn(async (nonce: string) => {
    if (used.has(nonce)) return false;
    used.add(nonce);
    return true;
  });
  const state = { claimConfirmation } as unknown as DurableObjectStub<UserState>;
  const secret = "fixed-confirmation-secret-only-for-tests";
  const confirm = actionConfirmation(secret, tenant, state);
  const ctx = { mcpReq: { requestState: () => undefined } } as unknown as ServerContext;
  const intent = { tool: "remove_member", args: { member: "fixture" }, summary: "Remove company access?", phrase: "REMOVE" };
  const pending = await confirm(ctx, intent, undefined);
  expect(pending).toMatchObject({ structuredContent: { confirmationRequired: true } });
  const data = pending as { structuredContent: { confirmationToken: string; phrase: string } };
  const answer = { token: data.structuredContent.confirmationToken, phrase: data.structuredContent.phrase };
  for (const change of [{ ...intent, tool: "clear_draft" }, { ...intent, args: { member: "someone-else" } }]) {
    expect(await confirm(ctx, change, answer)).toMatchObject({ isError: true });
  }
  for (const actor of [{ ...tenant, orgId: "beta" }, { ...tenant, userId: "another-user" }]) {
    expect(await actionConfirmation(secret, actor, state)(ctx, intent, answer)).toMatchObject({ isError: true });
  }
  expect(await confirm(ctx, intent, { ...answer, phrase: "wrong" })).toMatchObject({ isError: true });
  const expired = vi.spyOn(Date, "now").mockReturnValue(Number(answer.token.split(".")[0]) + 1);
  try { expect(await confirm(ctx, intent, answer)).toMatchObject({ isError: true }); } finally { expired.mockRestore(); }
  expect(claimConfirmation).not.toHaveBeenCalled();
  expect(await confirm(ctx, intent, answer)).toBeNull();
  expect(await confirm(ctx, intent, answer)).toMatchObject({ isError: true });
});
