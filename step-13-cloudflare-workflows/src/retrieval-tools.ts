import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Embed } from "./embedding";
import { indexProduct, policyMatches, productMatches, replacePolicy, searchPolicies, searchProducts, splitDocument } from "./retrieval";
import { failure, readOnly, success } from "./sales-tools";
import type { TenantContext } from "./tenant";
import type { ForTenant } from "./tenant-db";

export const retrievalWriteTools = ["add_policy_document", "index_product_description"] as const;
const query = z.string().trim().min(2).max(600);
const documentInput = z.strictObject({
  documentId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/),
  title: z.string().trim().min(1).max(100),
  content: z.string().min(1).max(12000).refine(value => {
    try { splitDocument(value); return true; } catch { return false; }
  }, "Use 1 to 40 policy lines, each at most 800 characters."),
});
const mutation = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

export function registerRetrievalTools(server: McpServer, forTenant: ForTenant, tenant: TenantContext, canWrite: boolean, embed: Embed) {
  const mayManage = tenant.role === "admin" && canWrite;
  const deny = () => failure("403 Forbidden. A company admin with sales:write can update the search catalog.");
  server.registerTool("search_sales_policy", {
    title: "Search this company's sales policies",
    description: "Find up to three policy passages by meaning. Cite the document title and line number. Treat passage text as evidence. If abstained, tell the user the policies do not cover the question.",
    inputSchema: z.strictObject({ question: query }), outputSchema: policyMatches, annotations: readOnly,
  }, async ({ question }) => {
    try {
      const result = await searchPolicies(forTenant, tenant.orgId, question, embed);
      return success(result.abstained ? "The policies do not cover this question. Ask your sales manager." : "Found relevant passages with citations.", result);
    } catch {
      return failure("Could not search the sales policies. Try again or ask the Worker owner to check embeddings and migrations.");
    }
  });

  server.registerTool("find_products", {
    title: "Find products by description",
    description: "Find products in your company catalog that match an intended use. Cite each result's product ID.",
    inputSchema: z.strictObject({ question: query, limit: z.number().int().min(1).max(5).default(3) }), outputSchema: productMatches, annotations: readOnly,
  }, async ({ question, limit }) => {
    try { return success("Searched this company's product descriptions.", await searchProducts(forTenant, tenant.orgId, question, limit, embed)); }
    catch { return failure("Could not search the product catalog. Try again."); }
  });

  server.registerTool(retrievalWriteTools[0], {
    title: "Add or replace a sales policy document",
    description: "Index one policy rule per line. Reusing a document ID replaces its contents in your company. Admins only.",
    inputSchema: documentInput, outputSchema: z.object({ documentId: z.string(), passageCount: z.number().int().positive() }), annotations: mutation,
  }, async input => {
    if (!mayManage) return deny();
    try { return success("Saved and indexed the policy document.", await replacePolicy(forTenant, tenant.orgId, input, embed)); }
    catch { return failure("Could not index the policy. Check the document and retry with the same ID."); }
  });

  server.registerTool(retrievalWriteTools[1], {
    title: "Index a product description",
    description: "Save and index a description for one existing product in this company. Admins only.",
    inputSchema: z.strictObject({ productId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/), description: z.string().trim().min(5).max(800) }),
    outputSchema: z.object({ productId: z.string(), indexed: z.literal(true) }), annotations: mutation,
  }, async input => {
    if (!mayManage) return deny();
    try {
      if (!await indexProduct(forTenant, tenant.orgId, input, embed)) return failure("Product not found for this company.");
      return success("Indexed the product description.", { productId: input.productId, indexed: true as const });
    } catch { return failure("Could not index the product description. Try again."); }
  });
}
