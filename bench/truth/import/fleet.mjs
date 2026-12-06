#!/usr/bin/env node
// One-time import of the fleet-report truth: the hand checks of the 7 regrade fleets, the Jotform
// coverage matrix, the release states, and the frozen known-drift list (regrade plus the 9 corpus
// groups). Run from the repo root after `pnpm build:bench` and after fleets.mjs:
//   node bench/truth/import/fleet.mjs <research-dir> <jotform-case-dir>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fromFleetJson } from "../../../dist/bench/truth/tools/fleet-json.js";
import { fleetUnitOf } from "../../../dist/bench/truth/tools/fleet.js";

const [research, jotformCase] = process.argv.slice(2);
if (!research || !jotformCase) throw new Error("usage: fleet.mjs <research-dir> <jotform-case-dir>");
const EVIDENCE = join(research, "regrade-evidence", "fleet-report");
const OUT = join(process.cwd(), "bench", "data", "labels", "wire", "fleet");
mkdirSync(join(OUT, "recorded"), { recursive: true });
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const write = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const LABELED_AT = "2026-11-17";
const BY = "regrade grader (fleet-report) against SDK source, registries and the docs index; Postmark F01 corrected by the verifying agent";
const envelope = (id, source, provenance) => ({ schema: "bench.labels/v1", id, level: "wire", tool: "fleet", source, provenance, labeledBy: BY, labeledAt: LABELED_AT });
const lock = readJson(join(process.cwd(), "bench", "data", "corpus", "fleets.lock.json"));
const lockOrg = (org) => lock.orgs.find((row) => row.org === org);

// Hand verdicts, regrade/fleet-report.md section 4 and its verification. T: the fact holds and a
// buyer should act; T-weak: holds but not a defect, or the framing misleads; Partial: some items
// hold; F: the stated fact is wrong.
const T = "T", W = "T-weak", P = "Partial", F = "F";
const VERDICTS = {
  jotform: { F01: T, F02: T, F03: W, F04: T, F05: P, F06: T, F07: W, F08: P, F09: W, F10: T, F11: T, F12: T, F13: W, F14: T, F15: T, F16: T, F17: T, F18: F, F19: F, F20: W, F21: W, F22: W, F23: T, F24: T, F25: T, F26: T, F27: T, F28: T },
  dwolla: { F01: W, F02: W, F03: T, F04: T, F05: T },
  brevo: { F01: F, F02: F, F03: F, F04: F, F05: F, F06: F, F07: F, F08: F, F09: F, F10: F, F11: F, F12: F, F13: F, F14: F, F15: F, F32: T, F33: T, F40: F },
  activecampaign: { F01: T },
  postmark: { F01: P, F02: F, F03: F, F04: F, F05: F, F06: W, F07: F, F08: F, F09: F, F10: F, F11: F, F12: T, F13: T, F14: F, F15: F, F19: T, F20: T, F21: W, F22: T, F23: T, F24: T, F25: T },
  getresponse: { F01: W, F02: T },
  airtable: { F01: W, F02: T, F03: W, F04: W },
};
/** "Not judged" statements the regrade checked: all 24 true. */
const NOT_JUDGED = { dwolla: ["F06", "F07", "F08", "F09", "F10", "F11", "F12", "F13", "F14", "F15"], activecampaign: ["F02", "F03", "F04"], getresponse: ["F03", "F04", "F05", "F06", "F07", "F08", "F09"], airtable: ["F05", "F06", "F07", "F08"] };
const CLASS = { [T]: "defect", [W]: "true-not-defect", [P]: "false", [F]: "false" };

const orgs = [];
for (const [org, verdicts] of Object.entries(VERDICTS)) {
  const doc = readJson(join(EVIDENCE, org, "fleet", "fleet.json"));
  const trimmed = {
    schema: doc.schema,
    surfaces: doc.surfaces.map(({ id, label, judged, source, release }) => ({ id, label, judged, source, ...(release ? { release: { status: release.status, latestVersion: release.latestVersion, releasedAt: release.releasedAt } } : {}) })),
    findings: doc.findings.map(({ id, kind, severity, title, detail, operations, surfaces, evidence }) => ({ id, kind, severity, title, detail, operations, surfaces, evidence })),
  };
  write(join(OUT, "recorded", `${org}.fleet.json`), trimmed);
  const kernel = fromFleetJson(trimmed);
  const findings = [];
  for (const row of trimmed.findings) {
    const verdict = verdicts[row.id];
    if (!verdict) continue;
    const surfaces = row.surfaces?.length ? row.surfaces : ["fleet"];
    // The kernel splits one fleet finding into one per surface; the hand verdict is one unit, so
    // the first surface's kernel finding stands for it (bench/truth/tools/fleet.ts).
    const unit = fleetUnitOf(kernel, row);
    findings.push({
      id: row.id,
      key: `${row.kind}:${[...(row.operations ?? [])].sort().join(",")}`,
      class: CLASS[verdict],
      verdict,
      kind: row.kind,
      surfaces,
      ...(unit ? { fingerprint: unit.fingerprint, evidenceClass: unit.evidenceClass } : {}),
      title: row.title,
    });
  }
  const notJudged = (NOT_JUDGED[org] ?? []).map((id) => {
    const row = trimmed.findings.find((finding) => finding.id === id);
    return { id, source: (row?.surfaces?.[0] ?? "").replace(/^sdk:/, ""), true: true, title: row?.title };
  });
  const pinned = lockOrg(org);
  orgs.push({ org, stratum: pinned?.stratum ?? "buyer", heldOut: pinned?.heldOut ?? false, recorded: `recorded/${org}.fleet.json`, findings, ...(notJudged.length ? { notJudged } : {}) });
}
const tally = (rows) => rows.reduce((acc, row) => ({ ...acc, [row.class]: (acc[row.class] ?? 0) + 1 }), {});
write(join(OUT, "findings.json"), {
  ...envelope("wire/fleet/findings", "regrade-evidence/fleet-report/<org>/fleet/fleet.json at 9338690, verdicts in regrade/fleet-report.md section 4 (T to defect, T-weak to true-not-defect, Partial and F to false) and its verification (Postmark F01 Partial); imported by bench/truth/import/fleet.mjs", "observed-live"),
  classRule: "T: defect. T-weak: true-not-defect. Partial: false (the claim as stated does not hold in full). F: false.",
  counts: { judged: orgs.reduce((sum, org) => sum + org.findings.length, 0), byClass: tally(orgs.flatMap((org) => org.findings)), notJudgedStatements: orgs.reduce((sum, org) => sum + (org.notJudged?.length ?? 0), 0) },
  orgs,
});

// Jotform coverage matrix: docs operations (of the 56 in the docs model) covered per SDK, the
// hand-made table that the tool reproduces exactly (regrade section 3a, verified on a fresh run).
const docsModel = readJson(join(jotformCase, "jotform-from-docs.openapi.json"));
const deprecated = Object.entries(docsModel.paths).flatMap(([path, item]) => Object.entries(item).filter(([, op]) => op && op.deprecated).map(([method]) => `${method.toUpperCase()} ${path.replace(/\{[^}]+\}/g, "{}")}`));
const coverage = readJson(join(jotformCase, "coverage_rows.json"));
write(join(OUT, "jotform-matrix.json"), {
  ...envelope("wire/fleet/jotform-matrix", "internal/jotform-case.md (hand-made coverage table, 56-operation docs model), regrade/fleet-report.md 3a and its verification; deprecations from jotform-case/jotform-from-docs.openapi.json (5 operations marked deprecated) and coverage_rows.json (which clients call them); imported by bench/truth/import/fleet.mjs", "recorded"),
  docsOperations: 56,
  covered: { python: 46, php: 46, node: 47, java: 43, go: 40, ruby: 22 },
  coveredNotRead: { android: 39, csharp: 46, scala: 46, ios: 37 },
  deprecations: deprecated.sort(),
  deprecatedCalls: coverage.filter(([, path]) => /folder/.test(path)).map(([method, path, count, clients]) => ({ operation: `${method} ${path.replace("{p}", "{}")}`, calledBy: clients, count })),
  note: "The rubric row FR-07 counts 11 labeled deprecations; the evidence has 5 deprecated operations (all folder endpoints, live 400) called by 10 of 11 clients. deprecatedCalls lists which clients call each one.",
});

// Release state of the 11 SDKs that got an unreleased-changes finding: 7 were triggered by README
// or docs-only commits since the release, 4 by code or dependency changes (GitHub commits API since
// each release date, regrade-evidence/fleet-report/commits/).
const RELEASE = [
  ["jotform", "node", "released-no-code-since", "docs: readme, logo path update"],
  ["jotform", "python", "released-no-code-since", "readme fixes only"],
  ["dwolla", "ruby", "released-no-code-since", "Update README.md (#74)"],
  ["dwolla", "swagger-php", "released-no-code-since", "a README note pointing to the new PHP SDK"],
  ["postmark", "php", "released-no-code-since", "README and link fixes"],
  ["getresponse", "php", "released-no-code-since", "README: abandoned, points to the new SDK"],
  ["airtable", "js", "released-no-code-since", "Update README.md (#416)"],
  ["activecampaign", "php", "unreleased-code-changes", "12 commits including Fix requiring curl"],
  ["airtable", "ruby", "unreleased-code-changes", "9 commits, some code"],
  ["postmark", "cli", "unreleased-code-changes", "dependency bumps (braces, express, follow-redirects)"],
  ["postmark", "java", "unreleased-code-changes", "a defect fix and a dependency bump"],
];
write(join(OUT, "release-state.json"), {
  ...envelope("wire/fleet/release-state", "regrade-evidence/fleet-report/commits/*.json (commits since each release), regrade/fleet-report.md 4h; imported by bench/truth/import/fleet.mjs", "observed-live"),
  states: { "released-no-code-since": "only README or docs commits since the release: not an unreleased change", "unreleased-code-changes": "code or dependency commits since the release", "not-published": "no package manifest or registry entry" },
  sdks: RELEASE.map(([org, label, state, commits]) => ({ org, label, state, commits })),
  notPublished: ["java", "android", "ruby", "csharp", "scala", "ios"].map((label) => ({ org: "jotform", label, state: "not-published" })),
});

// ------------------------------------------------------------------------------------------------
// Known drift: frozen, with source links. Regrade cases first, then each corpus group's
// "drift a human can confirm in two minutes" table.
// ------------------------------------------------------------------------------------------------
const URL = /https?:\/\/[^\s)|`>\]]+/g;
const OP = /\b(GET|POST|PUT|PATCH|DELETE)\s+`?(\/[^\s`'",);|]+)/;
const PATH = /`(\/[A-Za-z0-9_{}./:-]+)`/;
function kindOf(text) {
  if (/\bverb\b|sends POST|POST for|uses POST|GET where/i.test(text)) return "verb-drift";
  if (/archived|404|repos? that 404|deprecated|empty|only README|placeholder/i.test(text)) return "release-state";
  if (/behind|latest is|majors?\b|stale|older|pins?\b|resolves .* current is/i.test(text)) return "stale-release";
  if (/lacks|missing|has no|absent|neither|not in|do not|does not have/i.test(text)) return "missing-in-sdk";
  return "drift";
}
const orgIds = new Map(lock.orgs.flatMap((row) => [[row.org, row.org], ...row.sources.map((source) => [source.repo.split("/")[0].toLowerCase(), row.org])]));
/** Corpus org names that differ from the lock's org ids. */
const ALIAS = { kinde: "kinde-oss", flyio: "fly", slack: "slackapi", segment: "segmentio", sentry: "getsentry", salesforce: "salesforcecli", notion: "makenotion", xero: "xeroapi", ramp: "ramp-public", moderntreasury: "modern-treasury" };
function orgId(name) {
  const plain = name.replace(/\*|`|\(.*?\)/g, "").trim();
  const key = plain.toLowerCase().replace(/\s+/g, "");
  if (ALIAS[key.replace(/[^a-z0-9-]/g, "")]) return ALIAS[key.replace(/[^a-z0-9-]/g, "")];
  return orgIds.get(key) ?? orgIds.get(key.replace(/[^a-z0-9-]/g, "")) ?? orgIds.get(plain.toLowerCase().split(/\s+/)[0]) ?? key.replace(/[^a-z0-9-]/g, "");
}
const items = [
  { id: "regrade-brevo-whatsapp-typo", org: "brevo", operation: "POST /whatsppCampaigns/template", kind: "path-drift", title: "brevo-ruby and brevo-java call POST /whatsppCampaigns/template, python calls whatsappCampaigns/template", sources: ["regrade/fleet-report.md 4c (lib/brevo/api/whats_app_campaigns_api.rb:106, WhatsAppCampaignsApi.java:193)"], foundByLockstep: "no (ruby and java not judged)" },
  { id: "regrade-jotform-labels-missing", org: "jotform", operation: "/label", kind: "missing-in-sdk", title: "the 8 documented label endpoints are missing in every SDK", sources: ["internal/jotform-case.md", "regrade/fleet-report.md 4a F04"], foundByLockstep: "yes (F04 and F05)" },
  { id: "regrade-jotform-go-post-for-get", org: "jotform", operation: "GET /form/{formId}/properties/{key}", kind: "verb-drift", title: "jotform-api-go sends POST for GET /form/{id}/properties/{key}", sources: ["regrade/fleet-report.md 4a F01 (v2/JotForm.go:435)"], foundByLockstep: "yes (F01)" },
  { id: "regrade-jotform-node-history-verb", org: "jotform", operation: "/user/history", kind: "verb-drift", title: "jotform-api-nodejs sends POST for /user/history", sources: ["regrade/fleet-report.md 4a F02 (lib/user.ts:137)"], foundByLockstep: "yes (F02)" },
  { id: "regrade-jotform-go-dead-route", org: "jotform", operation: "/user/report/{reportId}", kind: "dead-route", title: "jotform-api-go calls /user/report/{id}, which answers 404", sources: ["internal/jotform-case.md", "regrade/fleet-report.md 3b"], foundByLockstep: "partial (F12 plus F26, not linked)" },
  { id: "regrade-jotform-folders-deprecated", org: "jotform", operation: "/folder", kind: "deprecated-but-called", title: "folder endpoints are deprecated (live 400) and still called by 10 of 11 clients", sources: ["internal/jotform-case.md section 2"], foundByLockstep: "no" },
  { id: "regrade-resend-audiences", org: "resend", operation: "/audiences", kind: "path-drift", title: "resend npm 6.38.1 and PyPI 2.51.0 send /segments for the /audiences operations", sources: ["regrade/published-sdk-audit.md (F02, F03)"], foundByLockstep: "yes (audit F02/F03; fleet F01)" },
];
const corpusFiles = ["ai", "content-commerce", "identity", "infra", "messaging", "observability", "payments", "saas"];
for (const group of corpusFiles) {
  const lines = readFileSync(join(research, "campaign2", `corpus-${group}.md`), "utf8").split("\n");
  const start = lines.findIndex((line) => /^#/.test(line) && /(?:drift.*(?:confirm|two minutes|2-minute|per org))|concrete drift|visible drift/i.test(line));
  if (start < 0) continue;
  let index = lines.findIndex((line, at) => at > start && line.startsWith("|"));
  const header = lines[index].split("|").map((cell) => cell.trim());
  const foundAt = header.findIndex((cell) => /lockstep|tool saw|found by/i.test(cell));
  index += 2;
  let count = 0;
  for (; index < lines.length && lines[index].startsWith("|"); index += 1) {
    const cells = lines[index].split("|").slice(1, -1).map((cell) => cell.trim());
    const [orgName, drift] = cells;
    if (!drift || /^(none|\*\*none|no drift|nothing)/i.test(drift.replace(/\*\*/g, ""))) continue;
    count += 1;
    const text = cells.join(" ");
    const op = OP.exec(drift) ?? OP.exec(text);
    const path = PATH.exec(drift);
    items.push({
      id: `corpus-${group}-${String(count).padStart(2, "0")}`,
      org: orgId(orgName),
      ...(op ? { operation: `${op[1]} ${op[2].replace(/[.,:;]+$/, "")}` } : path ? { operation: path[1] } : {}),
      kind: kindOf(drift),
      title: drift.replace(/\*\*/g, "").slice(0, 400),
      sources: [...new Set(text.match(URL) ?? [])].map((url) => url.replace(/[.,;]+$/, "")),
      ...(foundAt > 0 && cells[foundAt - 1] ? { foundByLockstep: cells[foundAt - 1].slice(0, 200) } : {}),
      corpus: `campaign2/corpus-${group}.md`,
    });
  }
}
// forms-finance has no table; its per-org sections carry "Visible drift (MEASURED)" paragraphs.
{
  const lines = readFileSync(join(research, "campaign2", "corpus-forms-finance.md"), "utf8").split("\n");
  let org = "";
  let count = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const heading = /^### 4\.\d+ (.+)$/.exec(lines[index]);
    if (heading) org = heading[1];
    if (!/^- \*\*Visible drift \(MEASURED\):\*\*/.test(lines[index])) continue;
    let text = lines[index].replace(/^- \*\*Visible drift \(MEASURED\):\*\*\s*/, "");
    for (let next = index + 1; next < lines.length && /^\s{2,}\S/.test(lines[next]); next += 1) text += ` ${lines[next].trim()}`;
    if (!text.trim()) continue;
    count += 1;
    const op = OP.exec(text);
    const path = PATH.exec(text);
    items.push({ id: `corpus-forms-finance-${String(count).padStart(2, "0")}`, org: orgId(org), ...(op ? { operation: `${op[1]} ${op[2].replace(/[.,:;]+$/, "")}` } : path ? { operation: path[1] } : {}), kind: kindOf(text), title: text.slice(0, 400), sources: [...new Set(text.match(URL) ?? [])], corpus: "campaign2/corpus-forms-finance.md" });
  }
}
const known = items.map((item) => ({ ...item, inLock: Boolean(lockOrg(item.org)), matchable: Boolean(item.operation) }));
write(join(OUT, "known-drift.json"), {
  ...envelope("wire/fleet/known-drift", "regrade/fleet-report.md, regrade/published-sdk-audit.md, internal/jotform-case.md, and the 'drift a human can confirm in two minutes' sections of campaign2/corpus-*.md (9 groups); imported by bench/truth/import/fleet.mjs", "observed-live"),
  frozen: true,
  note: "Frozen on 2026-11-17: a new case is added with a new id, an existing case is never edited. operation is a substring the fleet --json output must contain for the item to count as reported; items with no operation (matchable false) can only be checked by hand. inLock: the org is pinned in bench/data/corpus/fleets.lock.json.",
  counts: { items: known.length, matchable: known.filter((item) => item.matchable).length, inLock: known.filter((item) => item.inLock).length },
  items: known,
});
process.stdout.write(`fleet: ${orgs.map((org) => `${org.org} ${org.findings.length}`).join(", ")}; notJudged ${orgs.reduce((sum, org) => sum + (org.notJudged?.length ?? 0), 0)}; deprecations ${deprecated.length}; known drift ${known.length} (${known.filter((item) => item.matchable).length} matchable, ${known.filter((item) => item.inLock).length} in the lock)\n`);
