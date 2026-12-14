import { z } from "zod";
import type { Embed } from "./embedding.ts";
import type { ForTenant } from "./tenant-db.ts";

export const similarityThreshold = 0.55;
export const passage = z.object({
  documentId: z.string(), title: z.string(), line: z.number().int().positive(), content: z.string(), similarity: z.number().finite(),
});
export const policyMatches = z.object({ abstained: z.boolean(), passages: z.array(passage).max(3) });
export const productMatches = z.object({ products: z.array(z.object({
  productId: z.string(), name: z.string(), description: z.string(), similarity: z.number().finite(),
})).max(5) });

export function splitDocument(content: string) {
  const rules = content.split(/\r?\n/).flatMap((text, index) => {
    const rule = text.trim();
    if (!rule || /^#/.test(rule)) return [];
    return [{ line: index + 1, content: rule }];
  });
  if (!rules.length || rules.length > 40 || rules.some(rule => rule.content.length > 800)) {
    throw new Error("Use 1 to 40 policy lines, each at most 800 characters.");
  }
  return rules;
}

function vectorLiteral(values: number[]) {
  return `[${values.join(",")}]`;
}

export async function searchPolicies(forTenant: ForTenant, orgId: string, question: string, embed: Embed) {
  const [query] = await embed([question]);
  const { rows } = await forTenant(db => db.query(`SELECT p.document_id AS "documentId", d.title, p.line, p.content,
    1 - (p.embedding <=> $2::public.vector) AS similarity
    FROM sales.policy_passages p JOIN sales.policy_documents d USING (org_id, document_id)
    WHERE p.org_id = $1 ORDER BY p.embedding <=> $2::public.vector, p.document_id, p.line LIMIT 3`, [orgId, vectorLiteral(query)]));
  const passages = z.array(passage).parse(rows).filter(row => row.similarity >= similarityThreshold);
  return policyMatches.parse({ abstained: passages.length === 0, passages });
}

export async function searchProducts(forTenant: ForTenant, orgId: string, question: string, limit: number, embed: Embed) {
  const [query] = await embed([question]);
  const { rows } = await forTenant(db => db.query(`SELECT product_id AS "productId", name, description,
    1 - (description_embedding <=> $2::public.vector) AS similarity
    FROM sales.products WHERE org_id = $1 AND description_embedding IS NOT NULL
    ORDER BY description_embedding <=> $2::public.vector, product_id LIMIT $3`, [orgId, vectorLiteral(query), limit]));
  const { products } = productMatches.parse({ products: rows });
  return { products: products.filter(product => product.similarity >= similarityThreshold) };
}

export async function replacePolicy(forTenant: ForTenant, orgId: string, input: { documentId: string; title: string; content: string }, embed: Embed) {
  const passages = splitDocument(input.content);
  const vectors = await embed(passages.map(item => item.content));
  const entries = passages.map((item, index) => ({ ...item, embedding: vectorLiteral(vectors[index]) }));
  await forTenant(async db => {
    await db.query(`INSERT INTO sales.policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)
      ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title`, [orgId, input.documentId, input.title]);
    await db.query("DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, input.documentId]);
    await db.query(`INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
      SELECT $1, $2, entry.line, entry.content, entry.embedding::public.vector
      FROM jsonb_to_recordset($3::jsonb) AS entry(line integer, content text, embedding text)`, [orgId, input.documentId, JSON.stringify(entries)]);
  }, "write");
  return { documentId: input.documentId, passageCount: entries.length };
}

export async function indexProduct(forTenant: ForTenant, orgId: string, input: { productId: string; description: string }, embed: Embed) {
  const [vector] = await embed([input.description]);
  const result = await forTenant(db => db.query(`UPDATE sales.products SET description = $3, description_embedding = $4::public.vector
    WHERE org_id = $1 AND product_id = $2`, [orgId, input.productId, input.description, vectorLiteral(vector)]), "write");
  return result.rowCount === 1;
}
