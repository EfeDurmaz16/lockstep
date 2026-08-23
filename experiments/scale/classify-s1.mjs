#!/usr/bin/env node
/** Draft MCLASS labels from S1 rows. Human reviews before CLASS.md. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const DECLARE = JSON.parse(readFileSync(join(ROOT, "experiments/scale/DECLARE.json"), "utf8"));

function loadRows() {
  const byId = new Map();
  const shardDir = join(ROOT, "experiments/scale/shards");
  if (existsSync(shardDir)) {
    for (const name of readdirSync(shardDir).filter((n) => n.endsWith(".json") && !n.startsWith("group-"))) {
      try {
        const row = JSON.parse(readFileSync(join(shardDir, name), "utf8"));
        if (row?.id) byId.set(row.id, row);
      } catch {
        /* skip incomplete */
      }
    }
  }
  const merged = join(ROOT, "experiments/scale/s1.json");
  if (existsSync(merged)) {
    const doc = JSON.parse(readFileSync(merged, "utf8"));
    for (const row of doc.rows ?? []) {
      if (row?.id) byId.set(row.id, row);
    }
  }
  return DECLARE.ids.map((id) => byId.get(id) ?? { id, claims_status: "cannot-run", reason: "missing" });
}

function firstFail(row) {
  const claim = (row.claims ?? []).find((c) => c && c.ok === false);
  const detail = claim?.detail ?? row.reason ?? "";
  return { claimId: claim?.id ?? row.run ?? "?", detail: String(detail) };
}

function classify(row) {
  if (row.claims_status === "pass") {
    return { column: "pass", cluster: "pass", evidence: "four claims ok" };
  }
  const { claimId, detail } = firstFail(row);
  const text = detail.toLowerCase();

  if (/timeout \d+ms/.test(text) || row.reason?.startsWith("timeout")) {
    return { column: "harness", cluster: "H-timeout", evidence: detail.slice(0, 240), claimId };
  }
  if (/no local spec|not in corpus|missing from every shard/.test(text) || /no local spec/.test(row.reason ?? "")) {
    return { column: "harness", cluster: "H-missing-file", evidence: detail.slice(0, 240), claimId };
  }
  if (/cannot find module|module not found|err_module_not_found/.test(text)) {
    return { column: "harness", cluster: "H-missing-module", evidence: detail.slice(0, 240), claimId };
  }
  if (/empty adapter|no adapter/.test(text)) {
    return { column: "harness", cluster: "H-empty-adapter", evidence: detail.slice(0, 240), claimId };
  }
  if (/could not seed|failed to seed|no seed|seed a record/.test(text)) {
    return { column: "harness", cluster: "H-seed", evidence: detail.slice(0, 240), claimId };
  }
  if (/expected 404, observed 40[01]/.test(text)) {
    return { column: "harness", cluster: "H-missing-status", evidence: detail.slice(0, 240), claimId };
  }
  if (/missing path param/.test(text)) {
    return { column: "harness", cluster: "H-capture", evidence: detail.slice(0, 240), claimId };
  }

  if (
    /typescript compile|expression expected|unexpected token|syntaxerror|eol while scanning|unterminated/.test(text)
  ) {
    return { column: "generator", cluster: "G-syntax", evidence: detail.slice(0, 240), claimId };
  }
  if (/nameerror|is not defined|is not callable|simplenamespace/.test(text)) {
    return { column: "generator", cluster: "G-python-name", evidence: detail.slice(0, 240), claimId };
  }
  if (/%3c|path encod|quote\(|urllib\.parse/.test(text)) {
    return { column: "generator", cluster: "G-path-encode", evidence: detail.slice(0, 240), claimId };
  }
  if (/import |importerror|modulenotfounderror/.test(text) && /generated|out\/|sdk/.test(text)) {
    return { column: "generator", cluster: "G-import", evidence: detail.slice(0, 240), claimId };
  }
  if (/parse_status/.test(JSON.stringify(row.parse_status)) && row.parse_status === "fail") {
    return { column: "spec", cluster: "S-parse", evidence: detail.slice(0, 240), claimId };
  }
  if (row.ir_status === "fail") {
    return { column: "spec", cluster: "S-ir", evidence: detail.slice(0, 240), claimId };
  }

  return { column: "review", cluster: "UNSURE", evidence: detail.slice(0, 400), claimId };
}

const rows = loadRows();
const classified = rows.map((row) => ({
  id: row.id,
  ops: row.operation_count ?? null,
  claims_status: row.claims_status,
  ...classify(row),
}));

const counts = { pass: 0, generator: 0, harness: 0, spec: 0, review: 0, missing: 0 };
for (const row of classified) {
  if (row.claims_status === "cannot-run" && row.cluster === "H-missing-file" && row.evidence === "missing") {
    counts.missing += 1;
  }
  counts[row.column] = (counts[row.column] ?? 0) + 1;
}

writeFileSync(
  join(ROOT, "experiments/scale/CLASS.draft.json"),
  `${JSON.stringify({ counts, classified }, null, 2)}\n`,
);
process.stdout.write(`${JSON.stringify(counts)}\n`);
for (const row of classified.filter((r) => r.column !== "pass")) {
  process.stdout.write(`${row.id}\t${row.ops}\t${row.column}\t${row.cluster}\t${row.evidence.slice(0, 80)}\n`);
}
