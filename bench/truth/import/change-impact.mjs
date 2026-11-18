#!/usr/bin/env node
// One-time import of the change-impact truth from the 2026-11-17 regrade evidence into
// bench/data/labels. Run from the repo root after `pnpm build` (fingerprints come from the
// built kernel adapter):
//   node bench/truth/import/change-impact.mjs <regrade-evidence>/change-impact
// Writes wire/change-impact/{singles,real-pairs,observe}.json, specs/, recorded/, and
// surface/change-impact/compile-breaks.json. The judging rule is in bench/data/labels/README.md
// ("change-impact"); this script applies it to the recorded rows once, and the result is frozen.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { diffFindings, judgeImpact, oasdiffFindings, SEVERITY_OF_BUCKET } from "../../../dist/bench/truth/tools/impact.js";

const evidence = process.argv[2];
if (!evidence) throw new Error("usage: change-impact.mjs <regrade-evidence>/change-impact");
const LABELS = join(process.cwd(), "bench", "data", "labels");
const WIRE = join(LABELS, "wire", "change-impact");
const SURFACE = join(LABELS, "surface", "change-impact");
for (const dir of [join(WIRE, "specs"), join(WIRE, "recorded"), SURFACE]) mkdirSync(dir, { recursive: true });

const LABELED_AT = "2026-11-17";
const BY = "regrade grader (change-impact), confirmed by the verifying agent";
const envelope = (id, level, tool, source, provenance, extra = {}) => ({
  schema: "bench.labels/v1",
  id,
  level,
  tool,
  source,
  provenance,
  labeledBy: BY,
  labeledAt: LABELED_AT,
  ...extra,
});
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

// The 40 labels: [id, change, bucket, lockstep-at-first-run, oasdiff-at-first-run].
const labels = JSON.parse(readFileSync(join(evidence, "labels.json"), "utf8"));
const DIRECTION = (id, change) => {
  if (/\(response\)|response/i.test(change)) return "response";
  if (/\(request\)|request|query param|header|body/i.test(change)) return "request";
  return undefined;
};

copyFileSync(join(evidence, "specs", "acme-v1.yaml"), join(WIRE, "specs", "acme-v1.yaml"));
copyFileSync(join(evidence, "specs", "acme-v2.yaml"), join(WIRE, "specs", "acme-v2.yaml"));

const recordedDiff = (id) => JSON.parse(readFileSync(join(evidence, "runs", "single", `${id}.diff.json`), "utf8"));
const recordedOasdiff = (id) => JSON.parse(readFileSync(join(evidence, "runs", "single", `${id}.oasdiff.json`), "utf8"));
/** Keep what the adapters read; drop machine paths and bulky surface lists. */
const trimDiff = (doc) => ({
  mode: doc.mode,
  breaking: doc.breaking,
  warning: doc.warning,
  safe: doc.safe,
  changes: doc.changes.map(({ id, kind, category, operationId, path, before, after }) => ({ id, kind, category, operationId, path, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) })),
});
const trimOasdiff = (rows) => rows.map(({ id, text, level, operation, operationId, path, section }) => ({ id, text, level, operation, operationId, path, section }));

const cases = [];
const singlesRows = new Map();
for (const [id, change, bucket] of labels) {
  copyFileSync(join(evidence, "specs", "single", `${id}.yaml`), join(WIRE, "specs", `${id}.yaml`));
  const diff = trimDiff(recordedDiff(id));
  const oas = trimOasdiff(recordedOasdiff(id));
  write(join(WIRE, "recorded", `${id}.diff.json`), diff);
  write(join(WIRE, "recorded", `${id}.oasdiff.json`), oas);
  singlesRows.set(id, { bucket, change, rows: diff.changes });
  const lockstep = diffFindings(diff);
  const reference = oasdiffFindings(oas);
  const defectBucket = bucket === "break" || bucket === "sdk-break";
  cases.push({
    id,
    change,
    bucket,
    spec: `specs/${id}.yaml`,
    ...(DIRECTION(id, change) ? { direction: DIRECTION(id, change) } : {}),
    input: { kind: "spec-pair", ref: `specs/acme-v1.yaml..specs/${id}.yaml` },
    // One change per pair: any change a tool reports on the pair is about it.
    expect: [{ id: `${id}/change`, match: { subject: "spec" }, class: defectBucket ? "defect" : "true-not-defect", severity: SEVERITY_OF_BUCKET[bucket], note: `bucket ${bucket}` }],
    judged: [...lockstep, ...reference].map((finding) => ({
      match: { fingerprint: finding.fingerprint, severity: finding.severity },
      class: judgeImpact(finding.severity, bucket),
      kind: finding.kind,
      evidenceClass: finding.evidenceClass,
      note: `${finding.tool} ${finding.severity} ${finding.kind} on a ${bucket} change`,
    })),
    provenance: "planted",
    labeledBy: BY,
    labeledAt: LABELED_AT,
  });
}
write(join(WIRE, "singles.json"), {
  ...envelope(
    "wire/change-impact/singles",
    "wire",
    "diff",
    "regrade-evidence/change-impact/labels.json (40 labels, unchanged since the first audit), specs/single/*.yaml from make_singles.py, runs/single/*.{diff,oasdiff}.json at 9338690 with oasdiff v1.38.0; imported by bench/truth/import/change-impact.mjs",
    "planted",
  ),
  base: "specs/acme-v1.yaml",
  buckets: {
    break: "a wire-incompatible change: an existing request or response stops working",
    "sdk-break": "wire-compatible, but code written against the generated SDK stops compiling or changes meaning",
    warn: "may break some callers (strict parsers, closed enums, success-status checks)",
    safe: "an existing caller keeps working",
  },
  cases,
});

// Real pairs: only the synthetic Acme pair is committed with its specs (vendor spec bodies are
// not committed). Each combined Acme row is mapped to the single label whose own row has the same
// category and leaf (and enum value); the class follows the same rule as the singles.
const leaf = (path) => String(path ?? "").replace(/\[\]/g, "").split(/[./]/).pop();
const rowKey = (row) => `${row.category}|${leaf(row.path)}|${JSON.stringify(row.before ?? row.after ?? null)}`;
const looseKey = (row) => `${row.category}|${leaf(row.path)}`;
const RANK = { break: 3, "sdk-break": 3, warn: 2, safe: 1 };
const acme = JSON.parse(readFileSync(join(evidence, "runs", "acme.new.json"), "utf8"));
const acmeRows = [];
for (const row of acme.changes) {
  const hits = [...singlesRows.entries()].filter(([, single]) => single.rows.some((own) => rowKey(own) === rowKey(row)));
  const loose = hits.length ? hits : [...singlesRows.entries()].filter(([, single]) => single.rows.some((own) => looseKey(own) === looseKey(row)));
  if (!loose.length) {
    acmeRows.push({ key: `${row.category}:${row.path}`, class: null, note: "no single label has this row: not judged" });
    continue;
  }
  const [labelId, label] = loose.sort((a, b) => RANK[b[1].bucket] - RANK[a[1].bucket])[0];
  const severity = { breaking: "high", warning: "medium", safe: "info" }[row.kind];
  const direction = DIRECTION(labelId, label.change);
  acmeRows.push({
    key: `${row.category}:${row.path}`,
    class: judgeImpact(severity, label.bucket),
    ...(direction ? { direction } : {}),
    labels: loose.map(([id]) => id),
    note: `${row.kind} on ${labelId} (${label.bucket})${loose.length > 1 ? `; rows of ${loose.map(([id]) => id).join(", ")} merged into this one` : ""}`,
  });
}
write(join(WIRE, "recorded", "acme.diff.json"), trimDiff(acme));
write(join(WIRE, "real-pairs.json"), {
  ...envelope(
    "wire/change-impact/real-pairs",
    "wire",
    "diff",
    "regrade-evidence/change-impact/runs/acme.new.json (combined Acme v1 to v2 at 9338690), rows mapped to the 40 single labels by category and leaf; imported by bench/truth/import/change-impact.mjs",
    "labeled-diff",
  ),
  pairs: [
    {
      id: "acme",
      base: "specs/acme-v1.yaml",
      head: "specs/acme-v2.yaml",
      changes: acmeRows.filter((row) => row.class !== null),
      notJudged: acmeRows.filter((row) => row.class === null).map((row) => row.key),
    },
  ],
  // Vendor pairs the regrade also ran. Their spec bodies are not committed; they are pinned by
  // sha256 in bench/data/corpus/gate-kits.json and carry no row labels yet.
  pinnedPairs: [
    { id: "adyen", base: "adyen-checkout-v70", head: "adyen-checkout", rows: { breaking: 32, warning: 0, safe: 5 } },
    { id: "clerk", base: "clerk-bapi-2024-10-01", head: "clerk-bapi-2026-05-12", rows: { breaking: 40, warning: 27, safe: 47 } },
    { id: "intercom", base: "intercom-2.14", head: "intercom", rows: { breaking: 30, warning: 4, safe: 166 }, note: "regrade: 140 of 175 methods marked breaking are reached by no breaking change (attrib_check.py); the affected set itself was not saved" },
  ],
});

// Observe set: Acme with the reference server. The tool counted 9 observed failures; the regrade
// shows 2 of them are over-claims (C20 safe enum-added, C08 a response field now required, label
// T38 safe), so the labeled count is 7. Predicted breaking: 13 rows, of which C03 (T21 safe),
// C08 (T38 safe) and C21 (T11 warn) are not wire breaks, so the labeled count is 10.
const observe = JSON.parse(readFileSync(join(evidence, "runs", "acme.observe.json"), "utf8"));
write(join(WIRE, "recorded", "acme.observe.json"), { mode: observe.mode, breaking: observe.breaking, warning: observe.warning, safe: observe.safe, observedFailures: observe.observedFailures, changes: observe.changes.map(({ id, kind, category, path, observed }) => ({ id, kind, category, path, observed })) });
write(join(WIRE, "observe.json"), {
  ...envelope(
    "wire/change-impact/observe",
    "wire",
    "diff",
    "regrade-evidence/change-impact/runs/acme.observe.json and regrade/change-impact.md section 6 (C7); imported by bench/truth/import/change-impact.mjs",
    "labeled-diff",
  ),
  pairs: [{ id: "acme", base: "specs/acme-v1.yaml", head: "specs/acme-v2.yaml", observedFailures: 7, predictedBreaking: 10, recorded: { observedFailures: observe.observedFailures, predictedBreaking: observe.breaking }, note: "observed over-claims C20 and C08; predicted breaking rows C03, C08, C21 are not wire breaks" }],
});

// Surface truth: compile errors of one fixed v1 caller per language against the kit generated
// from v1 plus the one change (tsc --strict, pyright 1.1.411 standard, go build -gcflags=-e).
const lang = JSON.parse(readFileSync(join(evidence, "runs", "lang-scored.json"), "utf8"));
const PY_READS_UNTESTED = new Set(["T14a", "T14b", "T15", "T16", "T35"]);
write(join(SURFACE, "compile-breaks.json"), {
  ...envelope(
    "surface/change-impact/compile-breaks",
    "surface",
    "bump",
    "regrade-evidence/change-impact/runs/lang-scored.json (compile_ts.sh, compile_py.sh, compile_go.sh with the callers in compile/{ts,py,go}-src, kits generated at 9338690); imported by bench/truth/import/change-impact.mjs",
    "observed-live",
    { relabel: "surface-v1" },
  ),
  generatedBy: "9338690",
  callers: "compile/{ts,py,go}-src in the regrade evidence: one fixed v1 caller per language, used the way each SDK's README does",
  cases: lang.map((row) => ({
    id: row.label,
    bucket: row.bucket,
    typescript: row.ts.compile_errors,
    python: PY_READS_UNTESTED.has(row.label) ? null : row.py.compile_errors,
    go: row.go.compile_errors,
    ...(PY_READS_UNTESTED.has(row.label) ? { untested: ["python"], note: "pyright cannot type a read of an optional response key through Union[TypedDict, Model]; the Python caller checks calls only" } : {}),
    recordedBump: { typescript: row.ts.bump, python: row.py.bump, go: row.go.bump },
  })),
});
process.stdout.write(`change-impact: ${cases.length} singles, ${acmeRows.length} Acme rows (${acmeRows.filter((row) => row.class === null).length} not judged), ${lang.length} compile cases\n`);
