// What bench reads of the judged org report (design PR 10 sections 7.2 to 7.4): the report.json that
// `lockstep fleet --out <dir>` (and `lockstep org --depth judged --out <dir>`) writes, the claim-keyed labels
// under bench/data/labels/wire/fleet/judged/, and the scorers the PR 10 criteria (bench/criteria/fleet-report/
// judged.ts) and gates (bench/gates/pr10.ts) share: precision per stratum and on the held-out orgs, false
// headlines, abstention, known drift (strict), evidence, unjudged share, deprecated clients.
// Measuring code: imports from src only the kernel. Bench never imports src/org (design PR 10 decision 9): the
// judged kind is read from each report row, and the table below only names the kind of a producer kind a
// fleet-era label carries.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import type { Finding, Severity } from "../../../src/findings/index.js";
import { matches } from "../match.js";
import type { JudgedFinding as LabelRow, LabelCase, LabelClass, ScoredFinding } from "../types.js";
import type { FleetView, FleetViewRow, PinnedOrgRow, SubjectMapper } from "./fleet-json.js";
import { rowKernels } from "./fleet-json.js";
import type { MeasureLine, OrgMeasure } from "./org.js";

// ------------------------------------------------------------------------------------------------
// Judged kinds (design PR 10 3.1), as bench names them.
// ------------------------------------------------------------------------------------------------

export const HEADLINE_KINDS = ["endpoint-missing-in-sdk", "verb-or-path-differs", "api-version-lag", "generator-input-lag", "surface-pins-old-sdk", "docs-sample-wrong"] as const;
export const OTHER_KINDS = ["sdk-calls-undocumented", "deprecated-still-shipped", "release-lag", "registry-vs-repo-mismatch", "dead-package-pointer", "mcp-tool-stale", "types-differ", "params-differ"] as const;
export const JUDGED_KINDS = [...HEADLINE_KINDS, ...OTHER_KINDS] as const;
export type JudgedKindName = (typeof JUDGED_KINDS)[number];
/** Kinds checked by opening two links (PR 2's fact gate), never by the ledger: not counted by the precision rows. */
export const FACT_KINDS: ReadonlySet<string> = new Set(["release-lag", "registry-vs-repo-mismatch", "dead-package-pointer"]);
/** The endpoint kinds FR-02 version 2 reads. */
export const ENDPOINT_KINDS: ReadonlySet<string> = new Set(["endpoint-missing-in-sdk", "verb-or-path-differs", "params-differ", "sdk-calls-undocumented"]);
/** The kinds a deprecated operation a client still sends is reported under. */
export const DEPRECATION_KINDS: ReadonlySet<string> = new Set(["deprecated-still-shipped"]);

/**
 * Producer kinds with one judged kind, for rows that do not carry `kind` and for the fleet-era labels the import
 * script restates. Producer kinds of PR 9's docs and surface audits are read from the row's own `kind` only.
 */
export const PRODUCER_KINDS: Readonly<Record<string, JudgedKindName>> = Object.freeze({
  "missing-in-sdk": "endpoint-missing-in-sdk",
  "verb-drift": "verb-or-path-differs",
  "path-drift": "verb-or-path-differs",
  "prefix-drift": "verb-or-path-differs",
  "api-version-lag": "api-version-lag",
  "generator-input-lag": "generator-input-lag",
  "manifest-endpoint-gap": "generator-input-lag",
  "surface-pins-old-sdk": "surface-pins-old-sdk",
  "sdk-only": "sdk-calls-undocumented",
  undocumented: "sdk-calls-undocumented",
  "deprecated-still-shipped": "deprecated-still-shipped",
  "endpoint-deprecated-live": "deprecated-still-shipped",
  "release-lag": "release-lag",
  "deprecated-or-archived-still-installable": "release-lag",
  "registry-vs-repo-mismatch": "registry-vs-repo-mismatch",
  "dead-package-pointer": "dead-package-pointer",
  "types-differ": "types-differ",
  "param-drift": "params-differ",
});

/** The label data set of one judged kind. */
export const judgedLabelId = (kind: string): string => `wire/fleet/judged/${kind}`;

// ------------------------------------------------------------------------------------------------
// report.json (lockstep.org-report/v2): the fields bench reads.
// ------------------------------------------------------------------------------------------------

export interface ReportProof {
  state?: string;
}
export interface ReportFix {
  kind?: string;
  language?: string;
  shape?: string;
  proof?: ReportProof;
  /** wireRepro: the check command and, when it was run, its exit. */
  check?: string;
  checkExit?: number | null;
}
export interface ReportFinding {
  finding: Finding;
  kind?: string;
  family?: string;
  surface?: string;
  basis?: "fact" | "finding";
  disposition?: string;
  hiddenBecause?: string;
  shownSeverity?: Severity;
  staleArtifact?: { role?: string; surface?: string; what?: string };
  omission?: unknown;
  fix?: ReportFix;
}
export interface ReportNotJudged {
  family?: string;
  surface?: string;
  probe?: string;
  code?: string;
  side?: string;
  detail?: string;
}
export interface JudgedReportDoc {
  schema?: string;
  digest?: string;
  findings: ReportFinding[];
  notJudged: ReportNotJudged[];
  ledger?: { reliable?: Array<{ kind: string; at: string }>; notYetReliable?: Array<{ kind: string }> };
  score?: { value?: number | null };
  story?: { paragraph?: string; template?: string | number };
  limits?: { passedUnexpectedly?: number; proofs?: number };
}

/** The report a run wrote in its --out dir; undefined when there is none. Throws on a file that is not a report. */
export function readJudgedReport(path: string): JudgedReportDoc | undefined {
  if (!existsSync(path)) return undefined;
  return parseJudgedReport(readFileSync(path, "utf8"), path);
}

export function parseJudgedReport(text: string, where = "report.json"): JudgedReportDoc {
  const doc = JSON.parse(text) as Partial<JudgedReportDoc> | null;
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.findings)) throw new Error(`${where}: not a judged report (no findings array)`);
  for (const [index, row] of doc.findings.entries()) {
    if (!row || typeof row !== "object" || !row.finding || typeof row.finding.kind !== "string") throw new Error(`${where}: findings[${index}] has no kernel finding`);
  }
  return { ...doc, findings: doc.findings, notJudged: Array.isArray(doc.notJudged) ? doc.notJudged : [] } as JudgedReportDoc;
}

/** The judged kind of a report row: its own `kind`, else the producer kind's. */
export function judgedKindOfRow(row: ReportFinding): string | undefined {
  return row.kind ?? PRODUCER_KINDS[row.finding.kind];
}

export const isShown = (row: ReportFinding): boolean => row.disposition === "shown";

// ------------------------------------------------------------------------------------------------
// Claims and labels. A label is keyed by FindingMatch { kind: producer kind, subject: "<owner>/<repo>[#dir]",
// operationKey } (design 7.4), with path parameters written "{}" so a label keeps matching whatever name the
// reference gives a hole; the finding's key is written the same way before bench/truth/match.ts compares.
// ------------------------------------------------------------------------------------------------

/** A hole is a brace pair with no slash, quote, space or brace inside, so JSON text run through it keeps its own braces. */
export const normalizeOperation = (key: string | undefined): string | undefined => key?.replace(/\{[^{}\s"/]*\}/g, "{}");

/** The claim of a kernel finding, as labels match it. A docs or spec subject stands for the surface it was seen in. */
export function claimOf(finding: Finding, map: SubjectMapper, surface?: string): ScoredFinding {
  let subject = finding.subject;
  if (subject === "docs" || subject === "spec") {
    const seen = (finding.anchors ?? []).find((anchor) => anchor.startsWith("seen-in:"));
    if (seen) subject = seen.slice("seen-in:".length);
    else if (surface && surface !== "docs" && surface !== "spec") subject = surface;
  }
  const operationKey = normalizeOperation(finding.operationKey);
  return {
    tool: finding.tool,
    code: finding.code,
    kind: finding.kind,
    blame: finding.blame,
    subject: map(subject),
    ...(operationKey ? { operationKey } : {}),
    ...(finding.anchors ? { anchors: finding.anchors } : {}),
    severity: finding.severity,
    evidenceClass: finding.evidenceClass,
    fingerprint: finding.fingerprint,
  };
}

/** A claim-keyed case: one restated claim (or one labeled candidate) of one org. */
export interface JudgedLabelCase extends LabelCase {
  org: string;
  /** The judged kind of the file the case is in. */
  judgedKind?: string;
}
export interface JudgedLabelFile {
  schema: "bench.labels/v1";
  id: string;
  judgedKind?: string;
  cases: JudgedLabelCase[];
}
export interface OrgLabels {
  org: string;
  stratum: "well-known" | "buyer";
  heldOut: boolean;
  rows: LabelRow[];
}

/** The org of a case: its own field, else the org its input names ("bench/data/corpus/fleets.lock.json <org>"). */
const orgOfCase = (row: Partial<JudgedLabelCase>): string | undefined => row.org ?? row.input?.ref?.split(/\s+/).at(-1);

/**
 * Every judged row per org over the given label files. Stratum and held-out come from the pinned lock when the org
 * is pinned (FR-13 version 2 reads heldOut from fleets.lock.json), else from the case.
 */
export function labelsByOrg(files: ReadonlyArray<JudgedLabelFile | undefined>, lock?: { orgs: readonly PinnedOrgRow[] }): Map<string, OrgLabels> {
  const out = new Map<string, OrgLabels>();
  for (const file of files) {
    for (const row of file?.cases ?? []) {
      const org = orgOfCase(row);
      if (!org || !row.judged?.length) continue;
      const pinned = lock?.orgs.find((candidate) => candidate.org === org);
      const entry = out.get(org) ?? { org, stratum: pinned?.stratum ?? row.stratum ?? "buyer", heldOut: pinned ? Boolean(pinned.heldOut) : Boolean(row.heldOut), rows: [] };
      entry.rows.push(...row.judged);
      out.set(org, entry);
    }
  }
  return out;
}

export function rulingOf(claim: ScoredFinding, rows: readonly LabelRow[] | undefined): LabelClass | undefined {
  return rows?.find((row) => matches(claim, row.match))?.class;
}

// ------------------------------------------------------------------------------------------------
// One org's judged run, and its shown claims.
// ------------------------------------------------------------------------------------------------

export interface JudgedRun {
  org: string;
  stratum: "well-known" | "buyer";
  heldOut: boolean;
  view?: FleetView;
  report?: JudgedReportDoc;
  /** Why the run gave no report, when it gave none. */
  problem?: string;
}

export interface ShownClaim {
  org: string;
  stratum: "well-known" | "buyer";
  heldOut: boolean;
  judgedKind: string;
  claim: ScoredFinding;
  shownSeverity?: Severity;
  ruling?: LabelClass;
  row: ReportFinding;
}

/** The shown findings of one run whose judged kind passes `keep`, each with its claim and its label. */
export function shownClaims(run: JudgedRun, labels: OrgLabels | undefined, map: SubjectMapper, keep: (kind: string) => boolean): ShownClaim[] {
  const out: ShownClaim[] = [];
  for (const row of run.report?.findings ?? []) {
    const judgedKind = judgedKindOfRow(row);
    if (!isShown(row) || !judgedKind || !keep(judgedKind)) continue;
    const claim = claimOf(row.finding, map, row.surface);
    const ruling = rulingOf(claim, labels?.rows);
    out.push({ org: run.org, stratum: run.stratum, heldOut: run.heldOut, judgedKind, claim, ...(row.shownSeverity ? { shownSeverity: row.shownSeverity } : {}), ...(ruling ? { ruling } : {}), row });
  }
  return out;
}

/** Finding-basis kinds: everything the ledger gates (the precision rows' population). */
export const findingBasis = (kind: string): boolean => !FACT_KINDS.has(kind);

// ------------------------------------------------------------------------------------------------
// Precision (FR-02 version 2, FR-13 version 2, G10-01, G10-02, G10-13 lines).
// ------------------------------------------------------------------------------------------------

export interface PrecisionLine {
  key: string;
  shown: number;
  /** Labeled shown findings, plus the unlabeled ones when they count as not defect. */
  judged: number;
  defect: number;
  unlabeled: number;
  /** True when the unlabeled ones exceed 10 percent of shown and so count as not defect. */
  unlabeledCounted: boolean;
}

/** The share of shown findings that may stay unlabeled before they count as not defect. */
export const UNJUDGED_SLACK = 0.1;
/** The fewest judged findings a stratum needs before its precision is read. */
export const MIN_JUDGED = 30;

/** One line per key: labeled shown findings, and the unlabeled rule of FR-02 version 2. */
export function precisionLines(claims: readonly ShownClaim[], keyOf: (claim: ShownClaim) => string, keys: readonly string[]): PrecisionLine[] {
  return keys.map((key) => {
    const mine = claims.filter((claim) => keyOf(claim) === key);
    const labeled = mine.filter((claim) => claim.ruling);
    const unlabeled = mine.length - labeled.length;
    const counted = mine.length > 0 && unlabeled > UNJUDGED_SLACK * mine.length;
    return { key, shown: mine.length, judged: labeled.length + (counted ? unlabeled : 0), defect: labeled.filter((claim) => claim.ruling === "defect").length, unlabeled, unlabeledCounted: counted };
  });
}

export const lineText = (line: PrecisionLine): string =>
  `${line.key}: ${line.defect} defect of ${line.judged} judged (${line.shown} shown, ${line.unlabeled} unlabeled${line.unlabeled ? (line.unlabeledCounted ? ", counted as not defect: more than 10 percent of shown" : ", reported as unjudged") : ""})`;

export interface Reading {
  status: "pass" | "fail" | "unknown";
  note: string;
  lines: string[];
}

/** FR-02 version 2's rule over the strata that have shown findings: at least 30 judged each, precision at least `bar` each. */
export function precisionReading(lines: readonly PrecisionLine[], scope: string, bar = 0.9): Reading {
  const present = lines.filter((line) => line.shown > 0);
  const text = lines.map(lineText);
  if (!present.length) return { status: "unknown", note: `${scope}: nothing of these kinds is shown`, lines: text };
  const thin = present.filter((line) => line.judged < MIN_JUDGED);
  if (thin.length) return { status: "unknown", note: `${scope}: fewer than ${MIN_JUDGED} judged shown findings in ${thin.map((line) => `${line.key} (${line.judged})`).join(", ")}`, lines: text };
  const low = present.filter((line) => line.defect / line.judged < bar);
  if (low.length) return { status: "fail", note: `${scope}: precision on class defect under ${bar} in ${low.map((line) => `${line.key} (${line.defect} of ${line.judged}, ${(line.defect / line.judged).toFixed(2)})`).join(", ")}`, lines: text };
  return { status: "pass", note: `${scope}: precision on class defect at least ${bar} in ${present.map((line) => `${line.key} (${line.defect} of ${line.judged})`).join(", ")}`, lines: text };
}

export const STRATA = ["well-known", "buyer"] as const;

/**
 * A gate measure over precision lines: one stratum line per stratum (compared by a per-stratum row), and the
 * held-out orgs on their own line, compared too once they have a judged finding. A stratum under 30 judged
 * cannot be read: the scorer says so instead of a number.
 */
export function precisionMeasure(strata: readonly PrecisionLine[], heldOut: PrecisionLine, notes: string[]): OrgMeasure | { cannot: string } {
  const thin = strata.filter((line) => line.judged < MIN_JUDGED);
  if (thin.length) return { cannot: `too few judged shown findings to read precision: ${strata.map((line) => `${line.key} ${line.judged} of ${MIN_JUDGED}`).join(", ")}${heldOut.judged ? `, held-out ${heldOut.judged}` : ""}` };
  const toLine = (line: PrecisionLine, stratum: boolean): MeasureLine => ({ key: line.key, successes: line.defect, n: line.judged, ...(stratum ? { stratum: true as const } : {}), detail: lineText(line) });
  const defect = strata.reduce((sum, line) => sum + line.defect, 0);
  const judged = strata.reduce((sum, line) => sum + line.judged, 0);
  return { value: judged ? defect / judged : 0, successes: defect, n: judged, unit: "proportion", lines: [...strata.map((line) => toLine(line, true)), toLine(heldOut, heldOut.judged > 0)], notes };
}

// ------------------------------------------------------------------------------------------------
// False headlines (G10-05) and unjudged share (G10-19).
// ------------------------------------------------------------------------------------------------

/** Labeled orgs whose report shows at least one finding and no labeled defect among what it shows, per stratum. */
export function falseHeadlines(runs: readonly JudgedRun[], claimsByOrg: ReadonlyMap<string, readonly ShownClaim[]>): { lines: MeasureLine[]; orgs: string[] } {
  const orgs: string[] = [];
  const lines = STRATA.map((stratum): MeasureLine => {
    const mine = runs.filter((run) => run.stratum === stratum && run.report);
    const bad = mine.filter((run) => {
      const claims = claimsByOrg.get(run.org) ?? [];
      return claims.length > 0 && !claims.some((claim) => claim.ruling === "defect");
    });
    orgs.push(...bad.map((run) => run.org));
    return { key: stratum, n: mine.length, value: bad.length, stratum: true, detail: `${bad.length} of ${mine.length} labeled orgs show findings and no labeled defect${bad.length ? ` (${bad.map((run) => run.org).join(", ")})` : ""}` };
  });
  return { lines, orgs };
}

// ------------------------------------------------------------------------------------------------
// Report mentions (FR-12 version 3) and known drift, strict (G10-06).
// ------------------------------------------------------------------------------------------------

/** True when an operation (a key or a bare path, holes written any way) appears in a row's text. */
export function mentions(row: unknown, operation: string): boolean {
  const want = normalizeOperation(operation)!;
  return normalizeOperation(JSON.stringify(row))!.includes(want);
}

/** Shown and fact rows, and not-judged rows, of a report that mention the operation (FR-12 version 3). */
export function reportMentions(report: JudgedReportDoc | undefined, operation: string): { shown: ReportFinding[]; fact: ReportFinding[]; notJudged: ReportNotJudged[] } {
  const rows = report?.findings ?? [];
  return {
    shown: rows.filter((row) => row.disposition === "shown" && mentions(row.finding, operation)),
    fact: rows.filter((row) => row.disposition === "fact" && mentions(row.finding, operation)),
    notJudged: (report?.notJudged ?? []).filter((row) => mentions(row, operation)),
  };
}

export interface KnownDriftItem {
  id: string;
  org: string;
  operation?: string;
}
export interface KnownDriftArtifact {
  /** The known-drift item id (wire/fleet/known-drift.json). */
  id: string;
  /** The artifact that must be named as behind: role ("sdk", "docs", "spec", ...) and "<owner>/<repo>[#dir]", "docs" or "spec". */
  artifact: { role?: string; surface?: string };
  kind?: string;
}

export interface KnownDriftScore {
  items: number;
  shownRight: string[];
  typed: string[];
  untyped: string[];
  contradicted: string[];
}

/**
 * G10-06 over the matchable items: an item is shown right when a shown row, or a fact row that is not an omission
 * ruling ("left out on purpose" is not drift reported), on its operation names the labeled artifact as behind; contradicted when a shown row on its operation names another artifact; typed when no
 * shown row names it right but a not-judged row or an omission fact mentions it; untyped otherwise.
 */
export function knownDriftStrict(items: readonly KnownDriftItem[], artifacts: ReadonlyMap<string, KnownDriftArtifact>, reports: ReadonlyMap<string, JudgedReportDoc | undefined>, mapOf: (org: string) => SubjectMapper): KnownDriftScore {
  const score: KnownDriftScore = { items: 0, shownRight: [], typed: [], untyped: [], contradicted: [] };
  for (const item of items.filter((candidate) => candidate.operation)) {
    score.items += 1;
    const found = reportMentions(reports.get(item.org), item.operation!);
    const want = artifacts.get(item.id)?.artifact;
    const map = mapOf(item.org);
    const names = (row: ReportFinding): boolean => {
      if (!want) return false;
      const stale = row.staleArtifact;
      if (!stale) return false;
      return (!want.role || stale.role === want.role) && (!want.surface || map(stale.surface ?? "") === want.surface);
    };
    const said = [...found.shown, ...found.fact.filter((row) => row.omission === undefined)];
    if (said.some(names)) score.shownRight.push(item.id);
    else if (found.shown.some((row) => row.staleArtifact && want)) score.contradicted.push(item.id);
    else if (found.notJudged.length || found.fact.some((row) => row.omission !== undefined)) score.typed.push(item.id);
    else score.untyped.push(item.id);
  }
  return score;
}

// ------------------------------------------------------------------------------------------------
// Evidence (FR-10's check, G10-14): every shown view row has, for each side, an evidence item whose file exists in
// the side's local tree and whose line holds the route's first static segment; plus a blame and a fingerprint.
// ------------------------------------------------------------------------------------------------

/** A shown drift row of the view: the PR 10 view says so; the old view's rows are read as FR-10 reads them. */
export function isShownViewRow(row: FleetViewRow): boolean {
  if (row.disposition !== undefined) return row.disposition === "shown";
  return !/not-judged|info|release|not-published|unreleased|lag/i.test(`${row.kind} ${row.severity}`);
}

/** The first static segment of a route ("GET /v1/orders/{}" gives "v1"). */
const firstSegment = (operation: string): string | undefined =>
  operation
    .slice(operation.indexOf(" ") + 1)
    .replace(/\{[^}]*\}/g, "")
    .split("/")
    .filter(Boolean)[0];

export interface EvidenceGap {
  row: string;
  why: string;
}

/**
 * FR-10's per-row check. `rootOf` gives a side's local tree (undefined when the side was not read from disk): a
 * folder for an SDK or the docs, the file itself for the spec. An evidence file is relative to that root, or an
 * absolute path inside it (the view gives the spec side as the spec file's own path, as FR-10 reads it).
 */
export function evidenceGaps(view: FleetView, rootOf: (side: string) => string | undefined): { shown: number; gaps: EvidenceGap[] } {
  const gaps: EvidenceGap[] = [];
  const shown = (view.findings ?? []).filter(isShownViewRow);
  const lines = new Map<string, string[] | undefined>();
  const fileLines = (path: string): string[] | undefined => {
    if (!lines.has(path)) lines.set(path, existsSync(path) ? readFileSync(path, "utf8").split("\n") : undefined);
    return lines.get(path);
  };
  shown.forEach((row, index) => {
    const id = row.id ?? `#${index}`;
    // A row the old conversion cannot read (no title) still has its own operations to check.
    let kernels: Finding[] = [];
    try {
      kernels = rowKernels(row, index);
    } catch {
      kernels = [];
    }
    const operations = [...(row.operations ?? []), ...kernels.flatMap((finding) => (finding.operationKey ? [finding.operationKey] : []))];
    const segments = operations.map(firstSegment).filter((segment): segment is string => Boolean(segment));
    const sides = new Set([...(row.surfaces ?? []), ...(row.evidence ?? []).map((item) => item.surface ?? "")].filter(Boolean));
    for (const side of sides) {
      const root = rootOf(side);
      const items = (row.evidence ?? []).filter((item) => item.surface === side);
      if (!root) {
        gaps.push({ row: id, why: `${side}: not read from a local tree, so no file can be opened at a pinned commit` });
        continue;
      }
      const ok = items.some((item) => {
        if (!item.file || !item.line) return false;
        const path = isAbsolute(item.file) ? item.file : join(root, item.file);
        if (path !== root && !path.startsWith(`${root}${sep}`)) return false;
        const text = fileLines(path)?.[item.line - 1];
        return text !== undefined && segments.some((segment) => text.includes(segment));
      });
      if (!ok) gaps.push({ row: id, why: `${side}: no evidence whose file and line carry the route` });
    }
    // The view row itself must carry both (design 4.10), as FR-10 reads it; the old conversion would invent them.
    if (!row.blame) gaps.push({ row: id, why: "no blame" });
    if (!row.fingerprint) gaps.push({ row: id, why: "no fingerprint" });
  });
  return { shown: shown.length, gaps };
}

// ------------------------------------------------------------------------------------------------
// Abstention (G10-07) and deprecated clients (FR-07 version 2).
// ------------------------------------------------------------------------------------------------

export interface AbstainOrg {
  org: string;
  /** The NotJudgedCode(s) a correct report gives as the reason. */
  codes: string[];
}

/** An abstaining org is right when its report shows no finding-basis finding and a not-judged row gives an expected code. */
export function abstainedRight(report: JudgedReportDoc | undefined, expected: AbstainOrg): { ok: boolean; why: string } {
  if (!report) return { ok: false, why: "no report" };
  const shown = report.findings.filter((row) => isShown(row) && findingBasis(judgedKindOfRow(row) ?? ""));
  const codes = report.notJudged.map((row) => row.code ?? "");
  const reason = codes.some((code) => expected.codes.includes(code));
  if (shown.length) return { ok: false, why: `${shown.length} shown finding(s)` };
  if (!reason) return { ok: false, why: `no not-judged row with ${expected.codes.join(" or ")} (got ${[...new Set(codes)].join(", ") || "none"})` };
  return { ok: true, why: `0 shown, reason ${codes.find((code) => expected.codes.includes(code))}` };
}

export interface DeprecatedCall {
  operation: string;
  calledBy: string[];
}
/** A labeled client as a pinned source: its label in fleets.lock.json and, for a client that shares a repository, its folder. */
export interface ClientSource {
  client: string;
  label: string;
  /** Evidence under this folder belongs to the client ("v2/"). */
  under?: string;
  /** Evidence under this folder belongs to another client of the same repository. */
  notUnder?: string;
}

/**
 * The clients named by a deprecated-still-shipped finding (shown or fact) on one of the labeled deprecated
 * operations: the finding's subject is the client's repository, and its evidence or folder is the client's.
 */
export function namedClients(report: JudgedReportDoc | undefined, deprecations: readonly string[], clients: readonly ClientSource[], org: PinnedOrgRow | undefined, map: SubjectMapper): { named: string[]; findings: number } {
  const wanted = new Set(deprecations.map((operation) => normalizeOperation(operation)!));
  const rows = (report?.findings ?? []).filter((row) => (row.disposition === "shown" || row.disposition === "fact") && DEPRECATION_KINDS.has(judgedKindOfRow(row) ?? "") && wanted.has(normalizeOperation(row.finding.operationKey) ?? ""));
  const named = clients.filter((client) => {
    const pinned = org?.sources.find((source) => source.label === client.label);
    if (!pinned) return false;
    return rows.some((row) => {
      const subject = claimOf(row.finding, map, row.surface).subject;
      const [repo, dir] = subject.split("#");
      if (repo !== pinned.repo) return false;
      const files = [...(dir ? [`${dir}/`] : []), ...row.finding.evidence.flatMap((item) => (item.file ? [item.file.replace(/^\.?\//, "")] : []))];
      if (client.under && !files.some((file) => file.startsWith(client.under!))) return false;
      if (client.notUnder && files.length && files.every((file) => file.startsWith(client.notUnder!))) return false;
      return true;
    });
  });
  return { named: named.map((client) => client.client), findings: rows.length };
}

// ------------------------------------------------------------------------------------------------
// Fleet runs on pinned orgs (shared by the criteria and the gates): arguments and the docs snapshot.
// ------------------------------------------------------------------------------------------------

export interface DocsSite {
  id: string;
  org?: string;
  url?: string;
  snapshot?: { state?: string; path?: string | null };
}

/**
 * The recorded docs snapshot of an org (bench/data/corpus/docs-sites.lock.json): a local path, never the live
 * URL. `why` says what is missing when there is none.
 */
export function docsSnapshotOf(sites: { sites?: DocsSite[] } | undefined, org: string, base: string): { path?: string; why: string } {
  const site = sites?.sites?.find((row) => row.org === org || row.id === org);
  if (!site) return { why: `no docs site of ${org} in bench/data/corpus/docs-sites.lock.json` };
  if (site.snapshot?.state !== "taken" || !site.snapshot.path) return { why: `recorded docs snapshot pending (bench/data/corpus/docs-sites.lock.json ${site.id}: ${site.snapshot?.state ?? "no snapshot"})` };
  const path = site.snapshot.path.startsWith("/") ? site.snapshot.path : join(base, site.snapshot.path);
  if (!existsSync(path)) return { why: `the docs snapshot of ${site.id} is listed at ${site.snapshot.path} but is not on disk` };
  return { path, why: "" };
}

/**
 * `lockstep fleet` arguments for one pinned org: its sources as typed, a local docs snapshot when there is one,
 * --no-registry (a bench run asks no registry; release facts come from the recorded org store), JSON, an --out dir.
 */
export function judgedFleetArgs(sourceArgs: readonly string[], out: string, docs?: string): string[] {
  return [...sourceArgs, ...(docs ? ["--docs", docs] : []), "--no-registry", "--json", "--out", out];
}

/** The report a fleet run wrote: <out>/report.json. */
export const REPORT_FILE = "report.json";
