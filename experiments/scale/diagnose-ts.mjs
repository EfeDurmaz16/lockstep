#!/usr/bin/env node
/** Print TypeScript parse errors for a generated sdk.ts. Local spec only. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const id = process.argv[2];
if (!id) {
  process.stderr.write("usage: node experiments/scale/diagnose-ts.mjs <id>\n");
  process.exit(1);
}

function resolveLocal(entry) {
  const candidates = [];
  if (entry.file) candidates.push(join(ROOT, entry.file));
  for (const ext of ["json", "yaml", "yml"]) {
    candidates.push(join(ROOT, "experiments/corpus/snapshots", `${entry.id}.${ext}`));
    candidates.push(join(ROOT, "experiments/generation/specs", `${entry.id}.${ext}`));
  }
  return candidates.find((path) => existsSync(path));
}

const { loadCorpus } = await import(pathToFileURL(join(ROOT, "dist/src/generation-lab.js")).href);
const { parseOpenApi } = await import(pathToFileURL(join(ROOT, "dist/src/parse.js")).href);
const { generateSurfaces } = await import(pathToFileURL(join(ROOT, "dist/src/generate.js")).href);

const entry = loadCorpus(ROOT).find((row) => row.id === id);
if (!entry) throw new Error(`no corpus ${id}`);
const local = resolveLocal(entry);
if (!local) throw new Error(`no local ${id}`);
const ir = parseOpenApi(local, readFileSync(local, "utf8"));
const sdk = generateSurfaces(ir, { sanitizeIds: true }).files["sdk.ts"] ?? "";
mkdirSync(join(ROOT, "experiments/scale/out"), { recursive: true });
writeFileSync(join(ROOT, "experiments/scale/out", `${id}.sdk.ts`), sdk);
const file = ts.createSourceFile("sdk.ts", sdk, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
const scans = file.parseDiagnostics ?? [];
const result = ts.transpileModule(sdk, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, strict: true },
  reportDiagnostics: true,
  fileName: "sdk.ts",
});
const diagnostics = [...scans, ...(result.diagnostics ?? [])].filter((item) => item.category === ts.DiagnosticCategory.Error);
const lines = sdk.split("\n");
for (const item of diagnostics.slice(0, 12)) {
  const pos = item.start ?? 0;
  const loc = file.getLineAndCharacterOfPosition(pos);
  const message = ts.flattenDiagnosticMessageText(item.messageText, "\n");
  const line = lines[loc.line] ?? "";
  process.stdout.write(`${loc.line + 1}:${loc.character + 1} ${message}\n  ${line}\n`);
}
process.stdout.write(`errors=${diagnostics.length} bytes=${sdk.length}\n`);
