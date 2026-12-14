import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(entry => {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== "generated") return sourceFiles(path);
    return entry.isFile() && /\.tsx?$/.test(entry.name) ? [path] : [];
  }));
  return nested.flat();
}

const rules = [
  { name: "database driver belongs in src/tenant-db.ts", pattern: /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(?\s*)["'](?:pg|postgres|@neondatabase\/serverless)["']/, allowed: ["src/tenant-db.ts"] },
  { name: "tenant transactions and session variables belong in src/tenant-db.ts", pattern: /\bset_config\s*\(|["'`]BEGIN\b/, allowed: ["src/tenant-db.ts"] },
  { name: "company keys and object names come from src/tenant.ts", pattern: /(?:["'`]org:|\.idFromName\()/, allowed: ["src/tenant.ts"] },
  { name: "Worker secret bindings are read at the entrypoint", pattern: /\b(?:env|bindings)\.(?:BETTER_AUTH_SECRET|CONFIRMATION_SECRET|STRIPE_TEST_KEY|STRIPE_WEBHOOK_SECRET)\b/, allowed: ["src/index.ts"] },
  { name: "tool schemas cannot accept a company or user ID", pattern: /\b(?:orgId|userId|org_id|user_id)\s*:\s*z\./, allowed: ["src/tenant.ts", "src/mcp-auth.ts"] },
  { name: "each bootcamp step is self-contained", pattern: /["'][.]{1,2}\/.*\bstep-\d{2}-/, allowed: [] },
];

let violations = 0;
try {
  const root = process.argv[2] ?? ".";
  process.chdir(root);
  const sources = (await Promise.all([sourceFiles("src"), sourceFiles("widgets")])).flat().sort();
  await Promise.all(rules.flatMap(rule => rule.allowed).map(path => readFile(path, "utf8")));
  if (!sources.some(file => file.replaceAll("\\", "/").startsWith("widgets/"))) throw new Error("No widget sources found.");
  for (const source of sources) {
    const file = source.replaceAll("\\", "/");
    for (const [index, line] of (await readFile(source, "utf8")).split(/\r?\n/).entries()) {
      for (const rule of rules) {
        if (!rule.allowed.includes(file) && rule.pattern.test(line)) {
          console.error(`${file}:${index + 1}: ${rule.name}`);
          violations++;
        }
      }
    }
  }
  if (violations) process.exitCode = 1;
  else console.log(`Architecture check passed for ${sources.length} source files.`);
} catch (error) {
  console.error(`Architecture check could not read the required sources: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
}
