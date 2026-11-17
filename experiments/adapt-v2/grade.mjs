// Grade an adapt v2 mapping report against wire truth: which route each SDK method really
// sent when called against a localhost recorder (published-sdk-audit, 2026-11-17). The
// recorder is independent of adapt: it runs the SDK, adapt only reads its source.
//
//   node experiments/adapt-v2/grade.mjs <.lockstep/adapt/<id>.json> <truth.json>
//
// truth.json: { "methods": { "emails.get": [["GET", "/emails/p1"]], ... }, "unrecorded": ["automations.create", ...] }
import { readFileSync } from "node:fs";

const [reportPath, truthPath] = process.argv.slice(2);
const report = JSON.parse(readFileSync(reportPath, "utf8"));
const truth = JSON.parse(readFileSync(truthPath, "utf8"));

function matches(op, verb, url) {
  if (verb !== op.method) return false;
  const want = op.path.split("/").filter(Boolean);
  const got = url.split("?")[0].split("/").filter(Boolean);
  return want.length === got.length && want.every((segment, index) => segment.startsWith("{") || segment === got[index]);
}

const recorded = (op) => Object.entries(truth.methods).filter(([, requests]) => requests.some(([verb, url]) => matches(op, verb, url))).map(([method]) => method);
const handLabeled = (op) => (truth.hand ?? []).filter((row) => matches(op, row.request[0], row.request[1])).map((row) => row.method);
const sentBy = (op) => [...new Set([...recorded(op), ...handLabeled(op)])];

const rows = [];
let wrongHigh = 0, wrongAny = 0, falseMissing = 0, unverified = 0, correct = 0, trulyMissing = 0, byHand = 0;
for (const op of report.mappings) {
  const callers = sentBy(op);
  let verdict;
  if (op.evidence === "none") {
    if (callers.length) { verdict = "FALSE MISSING"; falseMissing += 1; }
    else { verdict = "missing (true)"; trulyMissing += 1; }
  } else if (handLabeled(op).includes(op.target) && !recorded(op).includes(op.target)) {
    verdict = "correct (hand-labeled source line)"; correct += 1; byHand += 1;
  } else if (!(op.target in truth.methods)) {
    verdict = truth.unrecorded.includes(op.target) ? "unverified (recorder sent nothing)" : "unverified (not in truth)";
    unverified += 1;
  } else if (callers.includes(op.target)) {
    verdict = "correct"; correct += 1;
  } else {
    verdict = op.confidence === "high" ? "WRONG HIGH" : "wrong";
    wrongAny += 1;
    if (op.confidence === "high") wrongHigh += 1;
  }
  rows.push({ op: `${op.method} ${op.path}`, target: op.target || "-", confidence: op.evidence === "none" ? "-" : op.confidence, evidence: op.evidence, truth: callers.join(", ") || "-", verdict });
}
const show = process.argv.includes("--all") ? rows : rows.filter((row) => row.verdict !== "correct");
console.log("| Operation | adapt v2 target | Confidence | Evidence | Wire truth: methods that send it | Verdict |");
console.log("| --- | --- | --- | --- | --- | --- |");
for (const row of show) console.log(`| ${row.op} | ${row.target} | ${row.confidence} | ${row.evidence} | ${row.truth} | ${row.verdict} |`);
console.log("");
console.log(`operations ${rows.length}; correct ${correct} (${correct - byHand} by recorded wire, ${byHand} by hand-labeled source line); unverified ${unverified}; wrong ${wrongAny} (wrong high ${wrongHigh}); missing ${trulyMissing + falseMissing} (false missing ${falseMissing})`);
process.exit(wrongHigh || falseMissing ? 1 : 0);
