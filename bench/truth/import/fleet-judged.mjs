#!/usr/bin/env node
// One-time restatement of the frozen fleet labels (wire/fleet/findings.json, 200 rows) as claim-keyed cases
// (design PR 10 7.4). A label is a claim about the pinned world keyed by FindingMatch { kind: <producer kind>,
// subject: "<owner>/<repo>[#dir]", operationKey }, so it keeps matching when the engine changes. Only a row that
// names exactly one surface (an SDK) and one operation restates cleanly: a verb-drift row names two operations of
// one path, the reference's and the surface's own, and restates as the reference operation (the operation the
// producer keys verb-drift by). Rows on docs or spec surfaces, on several surfaces or several operations, and
// release rows (no operation) are left in the old file only. The old file is not edited (guard G6); the new cases
// go to wire/fleet/judged/<judged kind>.json. Run from the repo root after `pnpm build:bench`:
//   node bench/truth/import/fleet-judged.mjs [--check]
// --check prints the counts and writes nothing. The kind files also hold sampled cases (stage l1) that this script did
// not write; it refuses to overwrite a file that holds any, since rewriting it would drop them.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pinnedSourceOfLabel } from "../../../dist/bench/truth/tools/fleet-json.js";
import { PRODUCER_KINDS, judgedLabelId, normalizeOperation } from "../../../dist/bench/truth/tools/org-judged.js";

const check = process.argv.includes("--check");
const DATA = join(process.cwd(), "bench", "data");
const OUT = join(DATA, "labels", "wire", "fleet", "judged");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const old = readJson(join(DATA, "labels", "wire", "fleet", "findings.json"));
const lock = readJson(join(DATA, "corpus", "fleets.lock.json"));
const BY = `${old.labeledBy}; restated claim-keyed by bench/truth/import/fleet-judged.mjs (PR 10 agent, for founder review)`;
const ENDPOINT = new Set(["missing-in-sdk", "verb-drift", "path-drift", "prefix-drift", "param-drift", "undocumented", "sdk-only"]);

const opsOf = (row) => row.key.slice(row.key.indexOf(":") + 1).split(",").filter(Boolean);
const verbOf = (operation) => operation.split(" ")[0];
const pathOf = (operation) => operation.slice(operation.indexOf(" ") + 1);
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The one operation a row restates as, or why it cannot. */
function operationOf(row, label) {
  const ops = opsOf(row);
  if (row.kind === "verb-drift") {
    if (ops.length !== 2 || pathOf(ops[0]) !== pathOf(ops[1])) return { why: `verb-drift over ${ops.length} operations` };
    const said = new RegExp(`(?:^|[,:;]\\s*)${escape(label)} sends ([A-Z]+(?: and [A-Z]+)*)`).exec(row.title);
    if (!said) return { why: `the title does not say what ${label} sends` };
    const own = new Set(said[1].split(" and "));
    const reference = ops.filter((operation) => !own.has(verbOf(operation)));
    if (reference.length !== 1) return { why: `${reference.length} reference operations` };
    return { operation: reference[0] };
  }
  if (ops.length !== 1) return { why: "more than one" };
  return { operation: ops[0] };
}

const files = new Map();
const skipped = new Map();
const skip = (why, row, org) => {
  const list = skipped.get(why) ?? [];
  list.push(`${org}/${row.id}`);
  skipped.set(why, list);
};
let mapped = 0;
const moved = [];
for (const org of old.orgs) {
  const pinned = lock.orgs.find((row) => row.org === org.org);
  for (const row of org.findings) {
    if (!ENDPOINT.has(row.kind)) {
      skip(`kind ${row.kind} names no operation`, row, org.org);
      continue;
    }
    const surfaces = row.surfaces ?? [];
    if (surfaces.length !== 1 || !surfaces[0].startsWith("sdk:")) {
      skip(surfaces.length !== 1 ? "names several surfaces" : `names the ${surfaces[0]} surface, not an SDK`, row, org.org);
      continue;
    }
    const label = surfaces[0].slice("sdk:".length);
    const op = operationOf(row, label);
    if (!op.operation) {
      skip(`names several operations (${op.why})`, row, org.org);
      continue;
    }
    if (!pinned) {
      skip("org not pinned in fleets.lock.json", row, org.org);
      continue;
    }
    const source = pinnedSourceOfLabel(pinned, label);
    if (!source) {
      skip(`no pinned source for label ${label}`, row, org.org);
      continue;
    }
    const judgedKind = PRODUCER_KINDS[row.kind];
    const subject = source.dir ? `${source.repo}#${source.dir}` : source.repo;
    const stratum = pinned.stratum ?? org.stratum;
    const heldOut = pinned.heldOut === true;
    if (heldOut !== Boolean(org.heldOut) || stratum !== org.stratum) moved.push(`${org.org}: stratum ${org.stratum} to ${stratum}, heldOut ${Boolean(org.heldOut)} to ${heldOut}`);
    const file = files.get(judgedKind) ?? [];
    file.push({
      id: `${org.org}/${row.id}`,
      org: org.org,
      input: { kind: "org", ref: `bench/data/corpus/fleets.lock.json ${org.org}` },
      expect: [],
      judged: [
        {
          match: { kind: row.kind, subject, operationKey: normalizeOperation(op.operation) },
          class: row.class,
          kind: row.kind,
          evidenceClass: row.evidenceClass ?? "static-lexical",
          note: `carried from wire/fleet/findings.json ${org.org} ${row.id} (verdict ${row.verdict ?? row.class}): ${row.title}`,
        },
      ],
      provenance: "observed-live",
      labeledBy: BY,
      labeledAt: old.labeledAt,
      stratum,
      heldOut,
      carriedFrom: `wire/fleet/findings.json ${org.org} ${row.id} (${row.fingerprint ?? "no fingerprint"})`,
    });
    files.set(judgedKind, file);
    mapped += 1;
  }
}

const total = old.orgs.reduce((sum, org) => sum + org.findings.length, 0);
console.log(`${mapped} of ${total} rows restated as claim-keyed cases`);
for (const [kind, cases] of [...files].sort()) {
  const byClass = {};
  for (const item of cases) byClass[item.judged[0].class] = (byClass[item.judged[0].class] ?? 0) + 1;
  console.log(`  ${judgedLabelId(kind)}.json: ${cases.length} cases ${JSON.stringify(byClass)}`);
}
for (const [why, rows] of [...skipped].sort((a, b) => b[1].length - a[1].length)) console.log(`  not restated, ${why}: ${rows.length}`);
for (const line of [...new Set(moved)]) console.log(`  lock differs from the old org row: ${line}`);
if (check) process.exit(0);

for (const kind of files.keys()) {
  const path = join(OUT, `${kind}.json`);
  const kept = existsSync(path) ? readJson(path).cases.filter((item) => item.carriedFrom === undefined) : [];
  if (kept.length) {
    console.error(`${path} holds ${kept.length} cases this script did not write; rewriting it would drop them. Nothing written.`);
    process.exit(1);
  }
}

mkdirSync(OUT, { recursive: true });
for (const [kind, cases] of files) {
  const byClass = {};
  for (const item of cases) byClass[item.judged[0].class] = (byClass[item.judged[0].class] ?? 0) + 1;
  const body = {
    schema: "bench.labels/v1",
    id: judgedLabelId(kind),
    level: "wire",
    tool: "fleet",
    judgedKind: kind,
    source: `wire/fleet/findings.json (${old.source}), rows naming exactly one SDK surface and one operation, restated claim-keyed (design PR 10 7.4)`,
    provenance: "observed-live",
    labeledBy: BY,
    labeledAt: old.labeledAt,
    classRule: old.classRule,
    match: "FindingMatch { kind: producer kind, subject: <owner>/<repo>[#dir] of the pinned source the row names, operationKey with path holes written {} }; a verb-drift row is keyed by the reference operation",
    counts: { cases: cases.length, byClass },
    cases,
  };
  writeFileSync(join(OUT, `${kind}.json`), `${JSON.stringify(body, null, 2)}\n`);
}
