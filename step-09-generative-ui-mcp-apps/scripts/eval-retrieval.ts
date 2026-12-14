import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { URL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { z } from "zod";
import cases from "../evals/retrieval.json" with { type: "json" };
import policies from "../fixtures/sales-policies.json" with { type: "json" };
import { validatedEmbeddings, workerEmbedder, type Embed } from "../src/embedding.ts";
import { replacePolicy, searchPolicies, similarityThreshold } from "../src/retrieval.ts";
import type { ForTenant, TenantTransaction } from "../src/tenant-db.ts";

const caseSchema = z.object({
  tenant: z.enum(["shared", "enterprise"]),
  question: z.string().min(1),
  expected: z.union([z.literal("abstain"), z.object({ documentId: z.string(), line: z.number().int().positive() })]),
});
const questions = z.array(caseSchema).length(12).parse(cases);

function realEmbedder(): Embed {
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  assert(account && /^[a-f0-9]{32}$/.test(account) && token, "Workers AI evaluation requires a Cloudflare account ID and an API token with Workers AI access.");
  return async text => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/baai/bge-m3`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text }), signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Workers AI returned HTTP ${response.status}.`);
    return validatedEmbeddings((await response.json() as { result?: unknown }).result, text.length);
  };
}

const realModel = process.env.EMBEDDING_MODE === "workers-ai";
const embed = realModel ? realEmbedder() : workerEmbedder(undefined, true);
const db = new PGlite({ extensions: { vector } });

function withCompany(orgId: string): ForTenant {
  return async operation => db.transaction(async transaction => {
    await transaction.exec("SET LOCAL ROLE stockroom_connector");
    await transaction.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    // The evaluator uses the same Postgres statements through PGlite's query API.
    const scoped = { query: transaction.query.bind(transaction) } as unknown as TenantTransaction;
    return operation(scoped);
  });
}

try {
  // The shared migrations grant database privileges to a database named stockroom.
  await db.exec("CREATE DATABASE stockroom");
  await db.exec("CREATE TABLE public.stockroom_schema_migrations (filename text PRIMARY KEY)");
  const migrations = new URL("../db/migrations/", import.meta.url);
  for (const filename of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
    const sql = await readFile(new URL(filename, migrations), "utf8");
    await db.transaction(transaction => transaction.exec(sql));
  }

  for (const [company, policy] of Object.entries(policies)) await replacePolicy(withCompany(company), company, policy, embed);
  const wrongCompany = await withCompany("shared")(tx => tx.query("SELECT document_id FROM sales.policy_passages WHERE org_id = $1", ["enterprise"]));
  assert.equal(wrongCompany.rows.length, 0, "The shared company could see the enterprise company's policy.");

  let found = 0;
  let abstained = 0;
  for (const item of questions) {
    const expected = item.expected;
    const result = await searchPolicies(withCompany(item.tenant), item.tenant, item.question, embed);
    if (expected === "abstain") {
      if (result.abstained) abstained++;
      else console.error(`Expected abstention for the ${item.tenant} question: ${item.question}`);
    } else {
      if (result.passages.some(row => row.documentId === expected.documentId && row.line === expected.line && row.title === policies[item.tenant].title)) found++;
      else console.error(`Missing expected citation for the ${item.tenant} question: ${item.question}`);
    }
  }
  console.log(`${realModel ? "Workers AI" : "Offline fixture"} at ${similarityThreshold}: ${found}/10 found in the top three, ${abstained}/2 correct abstentions.`);
  if (found !== 10 || abstained !== 2) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : "Retrieval evaluation failed.");
  process.exitCode = 1;
} finally {
  await db.close();
}
