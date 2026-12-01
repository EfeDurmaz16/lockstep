/**
 * The access report (DESIGN 3.9, cuts C10 and C19): what a run was allowed to do, what it sent,
 * what it found and for whom, and what it could not prove. One data type, a text renderer and one
 * static HTML file.
 *
 * The HTML holds no script, no link, no remote font, image or style sheet: it can be mailed or
 * opened from a disk with the network off. Every value that comes from a run goes through `esc`.
 * No token can be printed from here: the only run text shown is what the findings already carry
 * (excerpts and repro lines the judge redacted), and the run directory is read for times only.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadPrecision, precisionFor } from "../findings/precision.js";
import { BLAMES, type Blame, type Finding } from "../findings/types.js";
import { codeInfo } from "../judge/codes.js";
import { EXCHANGES_FILE, readExchanges } from "../targets/replay.js";
import type { CrossTable } from "./cross.js";
import type { TeardownReport } from "../targets/types.js";
import type { AccessReport, AccessReportFinding, AccessReportOptions, Verdict } from "./types.js";
import { plural } from "./verdict.js";

/** Where the engine writes the TeardownReport of a run that created something: <run dir>/teardown.json. */
export const TEARDOWN_FILE = "teardown.json";

const BLAME_WORDS: Record<Blame, string> = {
  spec: "The spec",
  sdk: "An SDK",
  docs: "The docs",
  api: "The API",
  cli: "The CLI",
  mcp: "The MCP server",
  input: "The input",
  standin: "The stand-in",
  lockstep: "Lockstep",
  ambiguous: "Not decided between two parties",
};

function readCleanup(runDir: string): TeardownReport | undefined {
  const file = join(runDir, TEARDOWN_FILE);
  if (!existsSync(file)) return undefined;
  const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<TeardownReport>;
  if (typeof parsed.removed !== "number" || typeof parsed.skipped !== "number" || !Array.isArray(parsed.failed)) throw new Error(`${file}: not a teardown report (removed, failed, skipped)`);
  return { removed: parsed.removed, failed: parsed.failed, skipped: parsed.skipped };
}

/**
 * The first and last moment a request was on the wire. Exchanges carry milliseconds since their
 * recording server started, so the times are the run's start plus that offset: close to a second,
 * not exact. With no recording both are the run's start.
 */
function wireTimes(runDir: string, startedAt: string): { firstAt: string; lastAt: string } {
  const file = join(runDir, EXCHANGES_FILE);
  const start = Date.parse(startedAt);
  if (!existsSync(file) || Number.isNaN(start)) return { firstAt: startedAt, lastAt: startedAt };
  let first = Number.POSITIVE_INFINITY;
  let last = 0;
  for (const record of readExchanges(file)) {
    first = Math.min(first, record.exchange.startedMs);
    last = Math.max(last, record.exchange.startedMs + record.exchange.durationMs);
  }
  if (first === Number.POSITIVE_INFINITY) return { firstAt: startedAt, lastAt: startedAt };
  return { firstAt: new Date(start + first).toISOString(), lastAt: new Date(start + last).toISOString() };
}

/** Reads `<runDir>/exchanges.ndjson` (times only) and `<runDir>/teardown.json` when they exist. Nothing else is read from the run. */
export function buildAccessReport(verdict: Verdict, runDir: string, options: AccessReportOptions = {}): AccessReport {
  const run = verdict.run;
  const table = options.precision ?? loadPrecision();
  const groups = new Map<string, { blame: Blame; subject: string; findings: AccessReportFinding[] }>();
  for (const finding of verdict.findings) {
    const id = `${finding.blame}\u0000${finding.subject}`;
    let group = groups.get(id);
    if (!group) groups.set(id, (group = { blame: finding.blame, subject: finding.subject, findings: [] }));
    const precision = precisionFor(table, finding.kind, finding.evidenceClass);
    const exported = options.exported?.[finding.fingerprint];
    group.findings.push({ finding, ...(precision ? { precision } : {}), ...(exported?.length ? { exported } : {}) });
  }
  const byBlame = [...groups.values()].sort((a, b) => BLAMES.indexOf(a.blame) - BLAMES.indexOf(b.blame) || (a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0));

  const notProven: AccessReport["notProven"] = [];
  for (const row of verdict.operations) {
    for (const cell of row.subjects) {
      if (cell.status === "proven") continue;
      notProven.push({ operation: row.operation, subject: cell.subject, reason: row.status === "omitted" ? `omitted${cell.reason ? ` (${cell.reason})` : ""}` : (cell.reason ?? cell.status) });
    }
  }
  const cleanup = readCleanup(runDir);
  return {
    schema: "lockstep.access-report/v1",
    title: options.title ?? `Lockstep ${verdict.tool} report`,
    generatedAt: options.generatedAt ?? run.startedAt,
    lockstep: run.lockstep,
    scope: {
      spec: options.spec ?? run.contract,
      contract: run.contract,
      target: `${run.target.kind}${run.target.host ? ` ${run.target.host}` : ""}`,
      ...(run.target.policy ? { policy: run.target.policy } : {}),
      subjects: run.subjects,
    },
    requests: { sent: run.requests.sent, refused: run.requests.refused, byMethod: run.requests.byMethod, ...wireTimes(runDir, run.startedAt) },
    byBlame,
    notProven,
    coverage: verdict.coverage,
    ...(cleanup ? { cleanup } : {}),
    result: verdict.result,
    gating: [...verdict.gating],
    quarantined: verdict.quarantined.length,
    baselined: verdict.baselined.length,
    notes: [...verdict.notes],
    ...(verdict.cross ? { cross: verdict.cross } : {}),
  };
}

/* ------------------------------------------------------------ shared rows */

const RESULT_WORDS: Record<AccessReport["result"], string> = { pass: "Pass", fail: "Fail", "cannot-judge": "Cannot judge" };


function methodsOf(report: AccessReport): Array<[string, number]> {
  return Object.entries(report.requests.byMethod).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function policyRows(report: AccessReport): Array<[string, string]> {
  const policy = report.scope.policy;
  if (!policy) return [["Policy", "none: this target sends nothing outside this machine"]];
  return [
    ["Mode", policy.mode === "read-only" ? "read-only (GET and HEAD)" : `writes allowed to ${policy.hostAllow.join(", ") || "no host"}`],
    ["Deletes", policy.deletes === "never" ? "never" : "only what this run created"],
    ["Budget", `${policy.budget.maxRequests} requests, ${policy.budget.maxRps} per second, ${Math.round(policy.budget.maxWallMs / 1000)} s`],
    ["Request tag", policy.tagRequests ? policy.runTag || "(empty)" : "not tagged"],
    ["Bodies kept", policy.keepValues ? "values" : "shapes and hashes only"],
    ...(policy.denyOps.length ? ([["Never sent", policy.denyOps.join(", ")]] as Array<[string, string]>) : []),
    ...(policy.allowOps.length ? ([["Admitted by name", policy.allowOps.join(", ")]] as Array<[string, string]>) : []),
  ];
}

function scopeRows(report: AccessReport): Array<[string, string]> {
  return [
    ["Spec", report.scope.spec],
    ["Contract", report.scope.contract],
    ["Target", report.scope.target],
    ...policyRows(report),
    ["Subjects", report.scope.subjects.map((subject) => `${subject.id} (${subject.findingSubject}, ${subject.source}${subject.version ? ` ${subject.version}` : ""}${subject.latest ? (subject.latest.isLatest ? ", latest" : `, latest is ${subject.latest.version}`) : ""})`).join("; ") || "none"],
  ];
}

function coverageLine(report: AccessReport): string {
  const c = report.coverage;
  return `${c.proven} of ${plural(c.operations, "operation")} proven on every subject; provability index ${c.provabilityIndex.toFixed(2)}`;
}

function precisionLine(row: AccessReportFinding): string | undefined {
  const cell = row.precision;
  if (!cell) return undefined;
  return `measured precision of this kind (${cell.kind}, ${cell.evidenceClass}): ${cell.defect} real of ${cell.n} labeled, lower bound ${cell.lowerBound.toFixed(2)}`;
}

function evidenceLabel(item: Finding["evidence"][number]): string {
  return `${item.class}, ${item.source}${item.exchange !== undefined ? `, exchange ${item.exchange}` : ""}`;
}

function evidenceText(item: Finding["evidence"][number]): string {
  return item.excerpt ?? [item.file, item.anchor].filter((part) => part !== undefined && part !== "").join("#");
}

/** Reasons with their count and the first pairs, so 3,000 unproven pairs stay one screen. */
function notProvenGroups(report: AccessReport): Array<{ reason: string; pairs: number; subjects: string[]; sample: string[] }> {
  const groups = new Map<string, { reason: string; pairs: number; subjects: Set<string>; sample: string[] }>();
  for (const row of report.notProven) {
    let group = groups.get(row.reason);
    if (!group) groups.set(row.reason, (group = { reason: row.reason, pairs: 0, subjects: new Set(), sample: [] }));
    group.pairs += 1;
    group.subjects.add(row.subject);
    if (group.sample.length < 5 && !group.sample.includes(row.operation)) group.sample.push(row.operation);
  }
  return [...groups.values()].map((group) => ({ ...group, subjects: [...group.subjects] }));
}

/* ------------------------------------------------------------------ text */

export function renderAccessText(report: AccessReport): string {
  const lines: string[] = [];
  const section = (title: string): void => {
    lines.push("", title, "-".repeat(title.length));
  };
  const failing = new Set(report.gating);
  lines.push(report.title);
  lines.push(`Result: ${RESULT_WORDS[report.result]}. ${plural(report.gating.length, "finding")} ${report.gating.length === 1 ? "fails" : "fail"} the run.`);
  lines.push(`Generated ${report.generatedAt} by lockstep ${report.lockstep}`);

  section("Scope");
  for (const [name, value] of scopeRows(report)) lines.push(`${name}: ${value}`);

  section("Requests");
  lines.push(`Sent: ${report.requests.sent}. Refused before sending: ${report.requests.refused}.`);
  const methods = methodsOf(report);
  lines.push(`By method: ${methods.length ? methods.map(([method, n]) => `${method} ${n}`).join(", ") : "none"}`);
  lines.push(`First request ${report.requests.firstAt}, last ${report.requests.lastAt}`);

  section("Coverage");
  lines.push(coverageLine(report));
  for (const [subject, row] of Object.entries(report.coverage.bySubject)) lines.push(`  ${subject}: ${row.proven} proven, ${row.judged} judged, ${row.notProvable} not provable`);

  section("Findings");
  if (report.byBlame.length === 0) lines.push("None.");
  for (const group of report.byBlame) {
    lines.push(`${BLAME_WORDS[group.blame]} (${group.subject}): ${plural(group.findings.length, "finding")}`);
    for (const row of group.findings) {
      const finding = row.finding;
      lines.push(`  ${finding.code} [${failing.has(finding.fingerprint) ? "fails the run" : "advisory"}; ${finding.severity}; confidence ${finding.confidence}] ${codeInfo(finding.code)?.title ?? finding.kind}`);
      if (finding.operationKey) lines.push(`    ${finding.operationKey}`);
      lines.push(`    ${finding.claim}`);
      for (const item of finding.evidence) lines.push(`    evidence (${evidenceLabel(item)}): ${evidenceText(item)}`);
      if (finding.repro?.command) lines.push(`    repro: ${finding.repro.command}`);
      if (finding.repro?.curl) lines.push(`    curl: ${finding.repro.curl}`);
      if (finding.fix?.summary) lines.push(`    fix: ${finding.fix.summary}`);
      const precision = precisionLine(row);
      if (precision) lines.push(`    ${precision}`);
      for (const test of row.exported ?? []) lines.push(`    test (${test.kind}): ${test.path}, run with: ${test.runWith}`);
      lines.push(`    ${finding.fingerprint}`);
    }
  }
  lines.push(`Not shown here: ${report.quarantined} blamed on the engine itself (quarantined), ${report.baselined} accepted in the baseline.`);

  section("Not proven");
  const groups = notProvenGroups(report);
  if (groups.length === 0) lines.push("Every operation was proven on every subject.");
  for (const group of groups) {
    lines.push(`${group.reason}: ${plural(group.pairs, "operation and subject pair")} (${group.subjects.join(", ")})`);
    lines.push(`  for example ${group.sample.join("; ")}`);
  }
  for (const note of report.notes) lines.push(`Note: ${note}`);

  if (report.cleanup) {
    section("Cleanup");
    lines.push(`Removed: ${report.cleanup.removed}. Skipped: ${report.cleanup.skipped}. Failed: ${report.cleanup.failed.length}.`);
    for (const row of report.cleanup.failed) lines.push(`  still there: ${row.entry.resource} ${row.entry.id} (created by ${row.entry.created}, subject ${row.entry.subject})${row.status !== undefined ? `, HTTP ${row.status}` : ""}: ${row.detail}`);
  }
  return `${lines.join("\n")}\n`;
}

/* ------------------------------------------------------------------ html */

/** Every run value goes through here before it meets markup. */
export function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Plain CSS, system sans, one accent. Text colors clear 4.5:1 on their ground: #1F1F1F and #6F6F6F on #FDFDFD, #A5341E on #FDFDFD.
const STYLE = `
*{box-sizing:border-box}
body{margin:0;background:#FDFDFD;color:#1F1F1F;font:400 1rem/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;-webkit-text-size-adjust:100%}
main{max-width:46rem;margin:0 auto;padding:2rem 1.25rem 4rem}
h1{font-size:1.5rem;line-height:1.25;font-weight:600;margin:0 0 .5rem}
h2{font-size:.8125rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#6F6F6F;margin:2.5rem 0 .75rem;padding-top:1rem;border-top:1px solid #E8E8E8}
h3{font-size:1rem;font-weight:600;margin:1.5rem 0 .5rem}
p{margin:.25rem 0}
.muted{color:#6F6F6F}
.result{font-weight:600}
.fail{color:#A5341E}
dl{display:grid;grid-template-columns:minmax(6rem,auto) 1fr;gap:.25rem 1rem;margin:0}
dt{color:#6F6F6F}
dd{margin:0;overflow-wrap:anywhere}
.num{font-variant-numeric:tabular-nums;font-weight:600}
.finding{margin:0 0 1.25rem;padding:0 0 1.25rem;border-bottom:1px solid #E8E8E8}
.finding:last-child{border-bottom:0}
.tag{font-size:.8125rem;color:#6F6F6F}
.tag.fail{color:#A5341E;font-weight:500}
code,pre{font:400 .8125rem/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
pre{margin:.375rem 0;padding:.5rem .625rem;background:#F1F1F1;border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere}
ul{margin:.25rem 0;padding-left:1.25rem}
li{margin:.25rem 0;overflow-wrap:anywhere}
@media (max-width:30rem){main{padding:1.25rem 1rem 3rem}dl{grid-template-columns:1fr;gap:0}dd{margin-bottom:.5rem}}
@media print{body{background:#fff}pre{border:1px solid #E8E8E8}}
`.trim();

function dl(rows: ReadonlyArray<[string, string]>): string {
  return `<dl>${rows.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>`;
}

function findingHtml(row: AccessReportFinding, failing: boolean): string {
  const finding = row.finding;
  const parts: string[] = [];
  parts.push(`<p><strong>${esc(codeInfo(finding.code)?.title ?? finding.kind)}</strong></p>`);
  parts.push(`<p class="tag${failing ? " fail" : ""}">${esc(`${finding.code}, ${failing ? "fails the run" : "advisory"}, ${finding.severity}, confidence ${finding.confidence}`)}</p>`);
  if (finding.operationKey) parts.push(`<p><code>${esc(finding.operationKey)}</code></p>`);
  parts.push(`<p>${esc(finding.claim)}</p>`);
  for (const item of finding.evidence) {
    const text = evidenceText(item);
    parts.push(`<p class="muted">${esc(`Evidence (${evidenceLabel(item)})`)}</p>${text ? `<pre class="q">${esc(text)}</pre>` : ""}`);
  }
  if (finding.repro?.command) parts.push(`<p class="muted">Repro</p><pre class="q">${esc(finding.repro.command)}</pre>`);
  if (finding.repro?.curl) parts.push(`<p class="muted">Same request with curl</p><pre class="q">${esc(finding.repro.curl)}</pre>`);
  if (finding.fix?.summary) parts.push(`<p><span class="muted">Fix.</span> ${esc(finding.fix.summary)}</p>`);
  const precision = precisionLine(row);
  if (precision) parts.push(`<p class="muted">${esc(precision)}</p>`);
  for (const test of row.exported ?? []) parts.push(`<p class="muted">${esc(`Test (${test.kind}): ${test.path}`)}</p><pre class="q">${esc(test.runWith)}</pre>`);
  parts.push(`<p class="tag"><code>${esc(finding.fingerprint)}</code></p>`);
  return `<div class="finding">${parts.join("")}</div>`;
}

/** Where the published SDKs differ from each other: one block per field, most frequent first, then the first rows in full. */
function crossHtml(table: CrossTable): string {
  const parts: string[] = ["<h2>Where the SDKs differ</h2>"];
  parts.push(`<p>${esc(`${table.subjects.join(" and ")}: ${table.compared} calls made through every SDK with the same input and the same answers; ${table.same} the same on every SDK, ${table.compared - table.same} differ. ${table.notCompared} calls were not compared (an SDK could not make them).`)}</p>`);
  parts.push(`<p class="muted">${esc("Key order, header case, percent-encoding, headers the spec does not name, returned key case, and null against absent in a returned value are not differences. A side differs from the spec when its own call drew a finding on that field; a returned value matches when it equals the answer on the wire.")}</p>`);
  if (table.summary.length === 0) parts.push("<p>No difference.</p>");
  for (const row of table.summary.slice(0, 60)) {
    const blamed = Object.entries(row.blamed).map(([subject, n]) => `${subject} differs from the spec on ${n}`);
    const verdict = blamed.length ? blamed.join("; ") : row.specAllowsBoth === row.calls ? "the spec allows each value" : "which side matches the spec is unclear";
    const example = Object.entries(row.example.values).map(([subject, value]) => `${subject}: ${value}`).join("\n");
    parts.push(`<div class="finding"><p><strong>${esc(`${row.kind} ${row.field}`)}</strong></p><p class="tag">${esc(`${row.calls} call${row.calls === 1 ? "" : "s"}; ${verdict}`)}</p><p class="muted">${esc(`For example ${row.example.call}`)}</p><pre class="q">${esc(example)}</pre></div>`);
  }
  if (table.summary.length > 60) parts.push(`<p class="muted">${esc(`${table.summary.length - 60} more fields are in the JSON (cross.summary).`)}</p>`);
  return parts.join("");
}

/** One static file: no script, no link, no remote asset. Reads at phone width (one column under 30rem). */
export function renderAccessHtml(report: AccessReport): string {
  const failing = new Set(report.gating);
  const out: string[] = [];
  out.push(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(report.title)}</title><style>${STYLE}</style></head><body><main>`);
  out.push(`<h1>${esc(report.title)}</h1>`);
  out.push(`<p class="result${report.result === "pass" ? "" : " fail"}">${esc(`${RESULT_WORDS[report.result]}. ${plural(report.gating.length, "finding")} ${report.gating.length === 1 ? "fails" : "fail"} the run.`)}</p>`);
  out.push(`<p class="muted">${esc(`Generated ${report.generatedAt} by lockstep ${report.lockstep}`)}</p>`);

  out.push(`<h2>Scope</h2>${dl(scopeRows(report))}`);

  const methods = methodsOf(report);
  out.push(
    `<h2>Requests</h2>${dl([
      ["Sent", String(report.requests.sent)],
      ["Refused before sending", String(report.requests.refused)],
      ["By method", methods.length ? methods.map(([method, n]) => `${method} ${n}`).join(", ") : "none"],
      ["First request", report.requests.firstAt],
      ["Last request", report.requests.lastAt],
    ])}`,
  );

  out.push(`<h2>Coverage</h2><p class="num">${esc(coverageLine(report))}</p>`);
  out.push(dl(Object.entries(report.coverage.bySubject).map(([subject, row]) => [subject, `${row.proven} proven, ${row.judged} judged, ${row.notProvable} not provable`] as [string, string])));

  out.push("<h2>Findings</h2>");
  if (report.byBlame.length === 0) out.push("<p>None.</p>");
  for (const group of report.byBlame) {
    out.push(`<h3>${esc(`${BLAME_WORDS[group.blame]} (${group.subject}): ${plural(group.findings.length, "finding")}`)}</h3>`);
    for (const row of group.findings) out.push(findingHtml(row, failing.has(row.finding.fingerprint)));
  }
  out.push(`<p class="muted">${esc(`Not shown here: ${report.quarantined} blamed on the engine itself (quarantined), ${report.baselined} accepted in the baseline.`)}</p>`);

  out.push("<h2>Not proven</h2>");
  const groups = notProvenGroups(report);
  if (groups.length === 0) out.push("<p>Every operation was proven on every subject.</p>");
  else out.push(`<ul>${groups.map((group) => `<li><strong>${esc(group.reason)}</strong>: ${esc(`${plural(group.pairs, "operation and subject pair")} (${group.subjects.join(", ")})`)}<br><span class="muted">${esc(`for example ${group.sample.join("; ")}`)}</span></li>`).join("")}</ul>`);
  if (report.notes.length) out.push(`<ul>${report.notes.map((note) => `<li class="muted">${esc(note)}</li>`).join("")}</ul>`);

  if (report.cross) out.push(crossHtml(report.cross));

  if (report.cleanup) {
    out.push(`<h2>Cleanup</h2>${dl([["Removed", String(report.cleanup.removed)], ["Skipped", String(report.cleanup.skipped)], ["Failed", String(report.cleanup.failed.length)]])}`);
    if (report.cleanup.failed.length) {
      out.push(`<ul>${report.cleanup.failed.map((row) => `<li>${esc(`still there: ${row.entry.resource} ${row.entry.id} (created by ${row.entry.created}, subject ${row.entry.subject})${row.status !== undefined ? `, HTTP ${row.status}` : ""}: ${row.detail}`)}</li>`).join("")}</ul>`);
    }
  }
  out.push("</main></body></html>\n");
  return out.join("\n");
}
