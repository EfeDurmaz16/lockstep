#!/usr/bin/env node
/** Replay helper. Reads a local snapshot; does not commit it. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const specPath = process.argv[2] ?? join(ROOT, "experiments/corpus/snapshots/pagerduty.json");
const outDir = process.argv[3] ?? join(ROOT, "experiments/outside");

if (!existsSync(specPath)) {
  process.stderr.write(`missing snapshot: ${specPath}\n`);
  process.exit(1);
}

const distParse = join(ROOT, "dist/src/parse.js");
if (!existsSync(distParse)) {
  process.stderr.write("build first (pnpm build)\n");
  process.exit(1);
}

const { parseOpenApi } = await import(pathToFileURL(distParse).href);
const { scoreMhard } = await import(pathToFileURL(join(ROOT, "dist/src/outside-mhard.js")).href);
const { generateSurfaces } = await import(pathToFileURL(join(ROOT, "dist/src/generate.js")).href);

const id = specPath.replace(/^.*\//, "").replace(/\.(json|ya?ml)$/i, "");
const ir = parseOpenApi(id, readFileSync(specPath, "utf8"));
const report = scoreMhard(ir);
const ts = generateSurfaces(ir).files["sdk.ts"] ?? "";
const numbered = [...ts.matchAll(/^\s{4}([A-Za-z_][A-Za-z0-9_]*_\d+): \(/gm)].map((row) => row[1]);
const invented = [...ts.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*_(?:list|get|create|update|delete|action)_\d+)\b/g)].map(
  (row) => row[1],
);

const payload = {
  spec: id,
  path: specPath.replace(`${ROOT}/`, ""),
  measured: report.measured,
  reason: report.reason,
  authored: report.authored,
  totalOps: report.totalOps,
  mhard: report.mhard,
  role: report.role,
  numberedAliases: [...new Set(numbered)],
  inventedIds: [...new Set(invented)].slice(0, 40),
  rows: report.rows,
};

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "mhard.json"), `${JSON.stringify(payload, null, 2)}\n`);
process.stdout.write(
  JSON.stringify(
    {
      spec: id,
      measured: report.measured,
      reason: report.reason,
      authored: report.authored,
      totalOps: report.totalOps,
      mhard: report.mhard,
      role: report.role,
      numberedAliases: payload.numberedAliases.length,
      inventedIds: payload.inventedIds.length,
    },
    null,
    2,
  ) + "\n",
);
