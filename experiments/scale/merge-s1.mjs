#!/usr/bin/env node
/** Merge shard JSON files into experiments/scale/s1.json. Missing ids stay cannot-run. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const DECLARE = JSON.parse(readFileSync(join(ROOT, "experiments/scale/DECLARE.json"), "utf8"));
const outPath = process.argv.includes("--out")
  ? join(ROOT, process.argv[process.argv.indexOf("--out") + 1])
  : join(ROOT, "experiments/scale/s1.json");
const shardDir = join(ROOT, "experiments/scale/shards");

const byId = new Map();
const files = [];
if (existsSync(shardDir)) {
  for (const name of readdirSync(shardDir).filter((n) => n.endsWith(".json") && !n.startsWith("group-"))) {
    files.push(join(shardDir, name));
  }
}
for (const extra of ["s1-partial.json", "s1.json"]) {
  const path = join(ROOT, "experiments/scale", extra);
  if (existsSync(path) && extra !== "s1.json") files.push(path);
}

for (const file of files) {
  let doc;
  try {
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    continue;
  }
  const rows = Array.isArray(doc) ? doc : doc.id ? [doc] : doc.rows ?? doc.results ?? [];
  for (const row of rows) {
    if (!row?.id) continue;
    byId.set(row.id, { ...row, shard: file.replace(`${ROOT}/`, "") });
  }
}

const rows = DECLARE.ids.map((id) => {
  const row = byId.get(id);
  if (row) return row;
  return {
    id,
    claims_status: "cannot-run",
    reason: "missing from every shard",
    claims: [],
  };
});

const summary = {
  measured_at: new Date().toISOString(),
  declared: DECLARE.ids.length,
  present: rows.filter((row) => row.reason !== "missing from every shard").length,
  pass: rows.filter((row) => row.claims_status === "pass").length,
  fail: rows.filter((row) => row.claims_status === "fail").length,
  cannot_run: rows.filter((row) => row.claims_status === "cannot-run").length,
};

writeFileSync(outPath, `${JSON.stringify({ summary, rows }, null, 2)}\n`);
process.stdout.write(
  `M3CFULL ${summary.pass}/${summary.declared} pass=${summary.pass} fail=${summary.fail} cannot-run=${summary.cannot_run} present=${summary.present}\n`,
);
