#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

const FILES = [];

function addFile(abs, source) {
  if (!existsSync(abs) || !statSync(abs).isFile()) return;
  FILES.push({ abs, source, id: basename(abs).replace(/\.(json|ya?ml)$/i, "") });
}

for (const name of [
  "examples/harbor/openapi.yaml",
  "examples/harbor/openapi-v2.yaml",
  "examples/widget/openapi.yaml",
  "examples/customer/openapi.yaml",
  "examples/jikan/openapi.yaml",
  "examples/whop/openapi.yaml",
  "test/fixtures/grain-commerce.openapi.json",
  "test/fixtures/polar-slice.yaml",
  "test/fixtures/pokeapi-slice.yaml",
  "test/fixtures/quote-symbol.yaml",
  "test/fixtures/sse.yaml",
  "test/fixtures/envelope-create.yaml",
]) {
  addFile(join(ROOT, name), "committed");
}

function addDir(dir, source) {
  const abs = join(ROOT, dir);
  if (!existsSync(abs)) return;
  for (const name of readdirSync(abs).sort()) {
    if (!/\.(json|ya?ml)$/i.test(name)) continue;
    addFile(join(abs, name), source);
  }
}

addDir("experiments/corpus/snapshots", "corpus-snapshot");
addDir("experiments/generation/specs", "generation-spec");

function compact(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function staticSegs(path) {
  return path.split("/").filter((seg) => seg && !seg.startsWith("{") && !/^v\d+$/i.test(seg) && !/^(api|rest)$/i.test(seg));
}

function isMashed(id, path) {
  if (!id) return true;
  const cid = compact(id);
  const segs = staticSegs(path);
  if (segs.length >= 2) {
    const joined = compact(segs.join(""));
    if (joined.length >= 8 && cid.includes(joined)) return true;
  }
  const tokens = String(id)
    .split(/[^A-Za-z0-9]+|(?=[A-Z][a-z])/)
    .filter(Boolean);
  if (tokens.length >= 4 && segs.length >= 2) {
    const set = new Set(segs.map((seg) => seg.toLowerCase()));
    const hits = tokens.filter((tok) => set.has(tok.toLowerCase())).length;
    if (hits >= 3) return true;
  }
  return false;
}

function asRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function scoreDoc(doc) {
  const paths = asRecord(doc.paths);
  let ops = 0;
  let mashed = 0;
  let authored = 0;
  let params = 0;
  let described = 0;
  for (const [path, raw] of Object.entries(paths)) {
    const item = asRecord(raw);
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const [method, opRaw] of Object.entries(item)) {
      if (!METHODS.has(method)) continue;
      const op = asRecord(opRaw);
      ops += 1;
      if (typeof op.operationId === "string" && op.operationId.trim()) authored += 1;
      if (isMashed(typeof op.operationId === "string" ? op.operationId : "", path)) mashed += 1;
      for (const param of [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
        const row = asRecord(param);
        if (row.$ref) {
          params += 1;
          continue;
        }
        params += 1;
        if (typeof row.description === "string" && row.description.trim()) described += 1;
      }
    }
  }
  const schemas = Object.keys(asRecord(asRecord(doc.components).schemas ?? doc.definitions)).length;
  const mashedRate = ops ? mashed / ops : 0;
  const idRate = ops ? authored / ops : 0;
  const descRate = params ? described / params : 0;
  const schemaRatio = ops ? schemas / ops : 0;
  const fewSchemas = schemas < 15 || schemaRatio <= 0.25;
  const mashedEnough = mashedRate >= 0.4;
  const fifty = ops >= 50;
  const sparse = descRate <= 0.4;
  const meets = fewSchemas && mashedEnough && fifty && sparse;
  const mhardEligible = ops > 0 && idRate >= 0.5;
  const hardness =
    mashedRate + (1 - Math.min(schemaRatio, 1)) + (1 - descRate) + Math.min(ops / 500, 1);
  return {
    ops,
    schemas,
    mashed,
    mashedRate,
    authored,
    idRate,
    mhardEligible,
    params,
    described,
    descRate,
    schemaRatio,
    fewSchemas,
    mashedEnough,
    fifty,
    sparse,
    meets,
    hardness,
  };
}

const seen = new Set();
const rows = [];
for (const file of FILES) {
  const bytes = readFileSync(file.abs);
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (seen.has(sha)) continue;
  seen.add(sha);
  let doc;
  try {
    doc = /\.json$/i.test(file.abs) ? JSON.parse(bytes.toString("utf8")) : parseYaml(bytes.toString("utf8"));
  } catch {
    rows.push({
      id: file.id,
      path: relative(ROOT, file.abs),
      source: file.source,
      error: "parse-fail",
      ops: 0,
      schemas: 0,
      mashedRate: 0,
      descRate: 0,
      hardness: 0,
      meets: false,
    });
    continue;
  }
  if (!doc || typeof doc !== "object") continue;
  const scored = scoreDoc(doc);
  rows.push({
    id: file.id,
    path: relative(ROOT, file.abs),
    source: file.source,
    ...scored,
  });
}

rows.sort((a, b) => {
  if (a.meets !== b.meets) return a.meets ? -1 : 1;
  if (b.hardness !== a.hardness) return b.hardness - a.hardness;
  if (b.ops !== a.ops) return b.ops - a.ops;
  return a.id.localeCompare(b.id);
});

const meeting = rows.filter((row) => row.meets);
const mid = rows.filter((row) => row.fifty);
const winner = meeting[0] ?? mid[0];
const eligible = rows
  .filter((row) => row.mhardEligible)
  .slice()
  .sort((a, b) => b.hardness - a.hardness || b.ops - a.ops || a.id.localeCompare(b.id));
const mhardSpec = eligible[0];

const pct = (n) => `${(n * 100).toFixed(1)}%`;
const lines = [
  "# O0 scoring table",
  "",
  `Scored ${rows.length} unique OpenAPI files. Criterion: \`experiments/outside/CRITERION.md\`.`,
  meeting.length
    ? `Rows that meet all four: ${meeting.length}. Winner: **${winner.id}** (hardness ${winner.hardness.toFixed(3)}).`
    : `No row meets all four. Winner among ops >= 50: **${winner?.id ?? "none"}**.`,
  "",
  "MHARD eligibility is not a hardness signal. A spec is eligible when at least half its operations have an authored operationId. Missing ids still count as mashed for this table.",
  winner && !winner.mhardEligible
    ? `O0 winner **${winner.id}** is not eligible for MHARD (idRate ${pct(winner.idRate ?? 0)}).`
    : undefined,
  rows.find((row) => row.id === "attio")
    ? `Attio is second on hardness and not eligible (idRate ${pct(rows.find((row) => row.id === "attio").idRate ?? 0)}).`
    : undefined,
  mhardSpec
    ? `Highest hardness among eligible specs: **${mhardSpec.id}** (hardness ${mhardSpec.hardness.toFixed(3)}, idRate ${pct(mhardSpec.idRate)}, ${mhardSpec.ops} ops).`
    : "No scored spec is eligible for MHARD.",
  "",
  "| Rank | Id | Source | Ops | Schemas | Mash | Desc | Meet | Hardness | Path |",
  "| ---: | --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- |",
];

rows.forEach((row, i) => {
  if (row.error) {
    lines.push(`| ${i + 1} | ${row.id} | ${row.source} |  |  |  |  | parse-fail |  | ${row.path} |`);
    return;
  }
  lines.push(
    `| ${i + 1} | ${row.id} | ${row.source} | ${row.ops} | ${row.schemas} | ${pct(row.mashedRate)} | ${pct(row.descRate)} | ${row.meets ? "yes" : "no"} | ${row.hardness.toFixed(3)} | ${row.path} |`,
  );
});

lines.push("");
writeFileSync(join(ROOT, "experiments/outside/SCORING.md"), `${lines.filter((line) => line !== undefined).join("\n")}\n`);
writeFileSync(join(ROOT, "experiments/outside/scoring.json"), `${JSON.stringify({ winner, mhardSpec, meeting: meeting.map((row) => row.id), rows }, null, 2)}\n`);
process.stdout.write(`${lines.slice(0, 8).join("\n")}\n`);
process.stdout.write(`wrote experiments/outside/SCORING.md (${rows.length} rows)\n`);
