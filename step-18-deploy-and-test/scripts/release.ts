import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { z } from "zod";

const stage = z.enum(["staging", "production"]);
type Stage = z.infer<typeof stage>;
const environment = z.object({ name: z.string(), workers_dev: z.boolean(), vars: z.object({ BETTER_AUTH_URL: z.url() }),
  d1_databases: z.array(z.object({ binding: z.string(), database_id: z.string() })).min(1),
  kv_namespaces: z.array(z.object({ binding: z.string(), id: z.string() })).min(1),
  hyperdrive: z.array(z.object({ binding: z.string(), id: z.string() })).length(2),
  durable_objects: z.object({ bindings: z.array(z.object({ name: z.string() })).min(1) }),
  queues: z.object({ producers: z.array(z.object({ queue: z.string() })).min(2) }),
  workflows: z.array(z.object({ name: z.string() })).min(1),
});
const text = await readFile("wrangler.jsonc", "utf8");
const template = JSON.parse(text) as { env: Record<Stage, z.infer<typeof environment>> };
const staging = environment.parse(template.env.staging);
const production = environment.parse(template.env.production);
assert.notEqual(staging.name, production.name);
for (const queue of staging.queues.producers) assert(!production.queues.producers.some(binding => binding.queue === queue.queue));
for (const workflow of staging.workflows) assert(!production.workflows.some(binding => binding.name === workflow.name));

if (process.argv[2] === "--check") {
  console.log("Validated separate staging and production release templates.");
} else {
  const name = stage.parse(process.argv[2]);
  if (process.argv[3] !== "--deploy") throw new Error("Select a release environment and an explicit --deploy action.");
  await deploy(name);
}

async function deploy(name: Stage) {
  const identifier = z.string().regex(/^(?!0+$)[a-f0-9]{32}$/);
  const vars = z.object({ STOCKROOM_PUBLIC_ORIGIN: z.url(), STOCKROOM_AUTH_D1_ID: z.uuid(), STOCKROOM_SETTINGS_KV_ID: identifier,
    STOCKROOM_SHARED_HYPERDRIVE_ID: identifier, STOCKROOM_ENTERPRISE_HYPERDRIVE_ID: identifier }).parse(process.env);
  if (vars.STOCKROOM_AUTH_D1_ID === "00000000-0000-0000-0000-000000000000") throw new Error("Configure the release environment's D1 database.");
  if (vars.STOCKROOM_SHARED_HYPERDRIVE_ID === vars.STOCKROOM_ENTERPRISE_HYPERDRIVE_ID) throw new Error("Use distinct Hyperdrive connections for shared and dedicated data.");
  const origin = new URL(vars.STOCKROOM_PUBLIC_ORIGIN);
  if (origin.protocol !== "https:" || origin.href !== `${origin.origin}/`) throw new Error("Use an HTTPS origin without a path or credentials.");
  const workersDev = origin.hostname.endsWith(".workers.dev");
  if (name === "production" && workersDev) throw new Error("Configure the production custom domain.");
  const config = template.env[name];
  config.vars.BETTER_AUTH_URL = origin.origin;
  config.workers_dev = workersDev;
  if (!workersDev) Object.assign(config, { routes: [{ pattern: origin.hostname, custom_domain: true }] });
  config.d1_databases.find(binding => binding.binding === "AUTH_DB")!.database_id = vars.STOCKROOM_AUTH_D1_ID;
  config.kv_namespaces.find(binding => binding.binding === "TENANT_SETTINGS")!.id = vars.STOCKROOM_SETTINGS_KV_ID;
  config.hyperdrive.find(binding => binding.binding === "HYPERDRIVE")!.id = vars.STOCKROOM_SHARED_HYPERDRIVE_ID;
  config.hyperdrive.find(binding => binding.binding === "ENTERPRISE_HYPERDRIVE")!.id = vars.STOCKROOM_ENTERPRISE_HYPERDRIVE_ID;

  const file = `.wrangler.release.${randomUUID()}.json`;
  await writeFile(file, JSON.stringify(template, null, 2), { flag: "wx" });
  try {
    const result = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "deploy", "--config", file, "--env", name], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
  } finally {
    await unlink(file);
  }
}
