#!/usr/bin/env node
// One-time import of the false-missing truth for the reader (FR-17) from evidence already judged by
// hand: the published-SDK-audit regrade (adapt's missing rows on 3 npm SDKs and resend PyPI) and the
// fleet hand checks (wire/fleet/findings.json, regrade plus corpus reports). No new judgment is made
// here: every case keeps the class its source ruling gave. Run from the repo root:
//   node bench/truth/import/reader-labels.mjs <research-dir>
// <research-dir> is experiments/research/2026-11-17. Writes bench/data/labels/wire/reader/missing.json.
// Imports nothing from src and runs no reader: the inputs are evidence files and committed labels.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const research = process.argv[2];
if (!research) throw new Error("usage: reader-labels.mjs <research-dir>");
const ROOT = process.cwd();
const OUT = join(ROOT, "bench", "data", "labels", "wire", "reader");
// One time only. missing.json is wire truth: later stages appended references and hand-checked cases this
// import does not know, so a second run would drop them. The file is never re-imported.
if (existsSync(join(OUT, "missing.json"))) throw new Error("bench/data/labels/wire/reader/missing.json exists: wire truth is frozen and holds cases this import does not make; it is never re-imported");
const AUDIT = "regrade-evidence/published-sdk-audit";
const AUDIT_REPORT = "regrade/published-sdk-audit.md";
const FLEET_REPORT = "regrade/fleet-report.md";
const readText = (path) => readFileSync(path, "utf8");
const readJson = (path) => JSON.parse(readText(path));
const lines = (path) => readText(path).split("\n");

// ------------------------------------------------------------------------------------------------
// 1. adapt: every operation adapt left unmapped ("missing") on resend, openai and stripe npm, plus
// resend PyPI. The class follows the published-audit rule of bench/data/labels/README.md: a route the
// SDK sends is false; /audiences on resend (the SDK sends /segments) is a defect; a route no method
// sends (a legacy alias or a real gap) is true-not-defect.
// ------------------------------------------------------------------------------------------------

/** Rows the grader called true-stale or false-stale, and the report line that rules on each. */
const AUDIT_RULINGS = {
  "openai-ts": {
    "POST /embeddings": { class: "false", line: 101, note: "embeddings.create calls createEmbedding(this._client, ...) in another module" },
    "POST /organization/certificates/activate": { class: "false", line: 102, note: "this._client.getAPIList(path, Page, { method: 'post', body }): the verb is in the options object" },
    "POST /organization/certificates/deactivate": { class: "false", line: 102, note: "verb in the getAPIList options object" },
    "POST /organization/projects/{project_id}/certificates/activate": { class: "false", line: 102, note: "verb in the getAPIList options object" },
    "POST /organization/projects/{project_id}/certificates/deactivate": { class: "false", line: 102, note: "verb in the getAPIList options object" },
    "POST /fine_tuning/checkpoints/{fine_tuned_model_checkpoint}/permissions": { class: "false", line: 102, note: "verb in the getAPIList options object" },
    "POST /vector_stores/{vector_store_id}/search": { class: "false", line: 102, note: "verb in the getAPIList options object" },
    "POST /agents/sessions": { class: "false", line: 103, note: "the recorder saw beta.agents.sessions.create send it" },
    "GET /agents/sessions/{session_id}/subagents/{subagent_id}/turns/{turn_id}/items": { class: "false", line: 103, note: "the recorder saw the method send it" },
  },
  "stripe-ts": {
    "GET /v1/payment_methods": { class: "false", line: 104, note: "PaymentMethods.js:11-57 sends it (resource class PaymentMethodResource)" },
    "POST /v1/payment_methods": { class: "false", line: 104, note: "PaymentMethods.js:11-57" },
    "GET /v1/payment_methods/{payment_method}": { class: "false", line: 104, note: "PaymentMethods.js:11-57" },
    "POST /v1/payment_methods/{payment_method}": { class: "false", line: 104, note: "PaymentMethods.js:11-57" },
    "POST /v1/payment_methods/{payment_method}/attach": { class: "false", line: 104, note: "PaymentMethods.js:51" },
    "POST /v1/payment_methods/{payment_method}/detach": { class: "false", line: 104, note: "PaymentMethods.js:11-57" },
    "GET /v1/billing/credit_balance_summary": { class: "false", line: 105, note: "Billing/CreditBalanceSummary.js:11" },
  },
  "resend-py": {
    "GET /segments/{id}/contacts": { class: "false", line: 106, note: "contacts/_contacts.py: if segment_id: base_path = f\"/segments/{segment_id}/contacts\"" },
  },
};
const ADAPT_SDKS = [
  { id: "resend-ts", source: "npm:resend@6.38.1", grades: "grades/resend-ts.json", oldSet: "all 142 (row 58)" },
  { id: "openai-ts", source: "npm:openai@7.57.0", grades: "grades/openai-ts.json", oldSet: "all 9 unmapped rows are in the old 374 (row 59)" },
  { id: "stripe-ts", source: "npm:stripe@23.1.0", grades: "grades/stripe-ts.json", oldSet: "36 of these 62 are in the old 339 (row 60); membership is not marked per row in the evidence" },
  { id: "resend-py", source: "pypi:resend==2.51.0", grades: "grades/resend-py.json", oldSet: "not part of the 49 (PyPI)" },
];
const MOVED = /^\w+ \/audiences(\/|$)/;

function lineOf(fileLines, needle, from = 0) {
  const at = fileLines.findIndex((line, index) => index >= from && line.includes(needle));
  return at < 0 ? undefined : at + 1;
}

const cases = [];
const groups = [];
for (const sdk of ADAPT_SDKS) {
  const gradePath = join(research, AUDIT, sdk.grades);
  const gradeLines = lines(gradePath);
  const grades = readJson(gradePath);
  const rulings = AUDIT_RULINGS[sdk.id] ?? {};
  let count = 0;
  for (const row of grades.rows) {
    if (row.class !== "true-stale" && row.class !== "false-stale") continue;
    const ruling = rulings[row.op];
    let label;
    let note;
    let ruledAt;
    if (ruling) [label, note, ruledAt] = [ruling.class, ruling.note, ruling.line];
    else if (row.class === "false-stale") throw new Error(`${sdk.id} ${row.op}: false-stale with no ruling`);
    else if (MOVED.test(row.op) && sdk.id.startsWith("resend")) [label, note, ruledAt] = ["defect", "the SDK sends /segments for this /audiences operation (the API moved the route)", 58];
    else if (sdk.id === "stripe-ts") [label, note, ruledAt] = ["true-not-defect", "no method sends it: a legacy spec alias or a real gap; no literal in cjs/ (logs/stripe-ts-missing-grep.json)", 109];
    else throw new Error(`${sdk.id} ${row.op}: true-stale with no ruling`);
    const gradeLine = lineOf(gradeLines, `"op": "${row.op}"`);
    cases.push({
      id: `adapt/${sdk.id}/${row.op}`,
      source: sdk.source,
      operationKey: row.op,
      class: label,
      note,
      from: `${AUDIT}/${sdk.grades}:${gradeLine} (grader class ${row.class}); ${AUDIT_REPORT}:${ruledAt}`,
    });
    count += 1;
  }
  groups.push({ group: "adapt", sdk: sdk.id, source: sdk.source, cases: count, oldSet: sdk.oldSet });
}

// ------------------------------------------------------------------------------------------------
// 2. fleet: every missing-in-sdk finding with a hand verdict in wire/fleet/findings.json, one case
// per (SDK surface, operation). T is defect, T-weak true-not-defect, F false. A Partial finding is
// not split: its hand check does not say which operations hold, so it is listed in notImported.
// ------------------------------------------------------------------------------------------------

const FLEET = join(ROOT, "bench", "data", "labels", "wire", "fleet");
const findingsFile = readJson(join(FLEET, "findings.json"));
const lock = readJson(join(ROOT, "bench", "data", "corpus", "fleets.lock.json"));
/** Surface labels of the recorded runs to the label fleets.lock gives the same repository. */
const LABEL_ALIAS = { ts: "node", py: "python", rb: "ruby", "easypost-node": "node", "easypost-ruby": "ruby", "openai-node": "node", "openai-python": "python" };
/** The regrade's hand-check subsection per org (the corpus orgs carry their own source line). */
const REGRADE_SECTION = { jotform: "### 4a. Jotform", brevo: "### 4c. Brevo", postmark: "### 4e. Postmark" };
const fleetReport = lines(join(research, FLEET_REPORT));
/** "F07 to F11" or "F07, F09" covers F09. */
function coversId(cell, id) {
  const want = Number(id.slice(1));
  for (const part of cell.split(/,|\band\b/)) {
    const range = /F(\d+)\s+to\s+F(\d+)/.exec(part);
    if (range && want >= Number(range[1]) && want <= Number(range[2])) return true;
    for (const match of part.matchAll(/F(\d+)\b/g)) if (Number(match[1]) === want) return true;
  }
  return false;
}
function regradeLine(org, id) {
  const start = lineOf(fleetReport, REGRADE_SECTION[org]);
  if (!start) return undefined;
  for (let index = start; index < fleetReport.length && !/^### /.test(fleetReport[index] ?? ""); index += 1) {
    const cells = (fleetReport[index] ?? "").split("|");
    if (cells.length > 2 && coversId(cells[1] ?? "", id)) return index + 1;
  }
  return undefined;
}

const notImported = [];
for (const org of findingsFile.orgs) {
  const recorded = readJson(join(FLEET, org.recorded));
  const surfaceLabel = new Map((recorded.surfaces ?? []).map((surface) => [surface.id, surface.label]));
  const lockOrg = lock.orgs.find((row) => row.org === org.org);
  let count = 0;
  for (const finding of org.findings) {
    if (finding.kind !== "missing-in-sdk") continue;
    const row = recorded.findings.find((candidate) => candidate.id === finding.id);
    const from = finding.source ?? (regradeLine(org.org, finding.id) ? `${FLEET_REPORT}:${regradeLine(org.org, finding.id)}` : FLEET_REPORT);
    if (finding.verdict === "Partial") {
      notImported.push({ org: org.org, finding: finding.id, operations: row?.operations?.length ?? 0, reason: "Partial verdict: the hand check does not say which operations hold", from });
      continue;
    }
    for (const surface of finding.surfaces ?? []) {
      const label = surfaceLabel.get(surface) ?? surface.replace(/^sdk:/, "");
      const lockLabel = LABEL_ALIAS[label] ?? label;
      const pinned = lockOrg?.sources.find((source) => source.label === lockLabel);
      const source = pinned ? `${pinned.repo}@${pinned.sha.slice(0, 12)}` : `${org.org}:${label}`;
      for (const operation of row?.operations ?? []) {
        cases.push({
          id: `fleet/${org.run ?? org.org}/${finding.id}/${label}/${operation}`,
          source,
          operationKey: operation,
          class: finding.class,
          note: `${finding.verdict}: ${finding.title}${pinned ? "" : " (no fleets.lock source with this label)"}`,
          from: `${from}; bench/data/labels/wire/fleet/findings.json ${org.org} ${finding.id}`,
        });
        count += 1;
      }
    }
  }
  if (count) groups.push({ group: "fleet", org: org.org, run: org.run ?? org.org, cases: count });
}

const ids = new Set();
for (const row of cases) {
  if (ids.has(row.id)) throw new Error(`duplicate case id ${row.id}`);
  ids.add(row.id);
}
const tally = (rows) => rows.reduce((acc, row) => ({ ...acc, [row.class]: (acc[row.class] ?? 0) + 1 }), {});
const pick = (prefix) => cases.filter((row) => row.id.startsWith(prefix));
mkdirSync(OUT, { recursive: true });
writeFileSync(
  join(OUT, "missing.json"),
  `${JSON.stringify(
    {
      schema: "bench.labels/v1",
      id: "wire/reader/missing",
      level: "wire",
      tool: "read",
      source: `${AUDIT}/grades/{resend,openai,stripe,resend-py}.json with the rulings of ${AUDIT_REPORT} ('What the missing list still gets wrong' and the stripe alias paragraph), and the missing-in-sdk findings of bench/data/labels/wire/fleet/findings.json (regrade ${FLEET_REPORT} section 4 and the corpus hand checks of campaign2/corpus-*.md); imported by bench/truth/import/reader-labels.mjs`,
      provenance: "recorded",
      labeledBy: "regrade grader (published-sdk-audit and fleet-report) and the corpus agents, against SDK source; imported without new judgment",
      labeledAt: "2026-11-18",
      keyRule: "operationKey is METHOD plus a path. adapt cases carry the spec template ('GET /v1/payment_methods/{payment_method}'); fleet cases carry the route shape the fleet run printed, holes anonymous ('GET /users/{}'). Compare both through routeShape. source is a registry package (adapt) or 'owner/repo@sha12' from fleets.lock (fleet); the fleet runs read the corpus clones of 2026-11-17, the lock pins HEAD of 2026-11-18.",
      classRule: "defect: the SDK does not send it and the owner should act (resend /audiences moved to /segments, a hand-checked real gap). true-not-defect: the SDK does not send it, benignly (legacy alias, deprecated route, alternate route). false: the SDK sends it.",
      counts: {
        cases: cases.length,
        byClass: tally(cases),
        adaptNpm: { cases: pick("adapt/").filter((row) => !row.id.startsWith("adapt/resend-py")).length, byClass: tally(pick("adapt/").filter((row) => !row.id.startsWith("adapt/resend-py"))), regradeHeadline: "49 on the old operation sets (4 + 9 + 36), 13 false; this file holds today's full specs: 4 + 9 + 62" },
        workosGo: { cases: pick("fleet/workos-spec/").length, byClass: tally(pick("fleet/workos-spec/")), plan: "53 (49 false, 4 deprecated)" },
        easypost: { cases: pick("fleet/easypost/").length, byClass: tally(pick("fleet/easypost/")), plan: "30 findings (28 false); the 27 missing-in-sdk findings split into these operation cases, the 2 verb-drift and 1 param-drift findings are not missing claims" },
      },
      groups,
      notImported: [
        ...notImported,
        { org: "stripe", finding: "stripe PyPI adapt", operations: 596, reason: "covered by published-audit/PA-05 (538 of 596 sent by StripeClient services); no per-row hand ruling in the evidence", from: `${AUDIT_REPORT}:78` },
      ],
      cases,
    },
    null,
    2,
  )}\n`,
);
process.stdout.write(`missing: ${cases.length} cases ${JSON.stringify(tally(cases))}; not imported ${notImported.length} Partial findings\n`);
