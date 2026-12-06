// The lockstep.fleet/v1 view of a judged report (design PR 10 section 4.10; contract table in the t0 seam report,
// sections 3 and 5). `lockstep fleet --json` prints it and writes it as fleet.json; the PR 1 fleet criteria and the
// bench fleet adapter read it. It holds only what the report shows: shown findings, grouped one row per producer
// kind and operation shape, and one not-judged row per unread surface. Hidden and fact candidates stay in report.json.
import { makeFinding, SEVERITIES, type Evidence, type Finding, type Severity } from "../../findings/index.js";
import { parseOperationKey } from "../../match/key.js";
import { pathShape } from "../../match/route.js";
import { byText, isHeldBack, listedSeverity, worstSeverity } from "../judged/order.js";
import type { JudgedFinding, MatrixColumn, NotJudged } from "../judged/types.js";
import type { OrgSurface, ReleaseState } from "../types.js";
import { findingSentence, notJudgedSentence, verdictReason, VIEW_NOTES } from "./judged-wording.js";
import type { JudgedReport } from "./model.js";

export interface FleetV1Evidence {
  /** A view id: "sdk:<label>", "docs", "spec". */
  surface: string;
  /** Relative to the source root (the folder given for the surface); a URL for docs pages. */
  file?: string;
  line?: number;
  /** The method, operation id or excerpt the line is about. */
  where?: string;
}

export interface FleetV1Surface {
  id: string;
  family: string;
  kind: MatrixColumn["kind"];
  label: string;
  /** As typed: a local path, github:o/r#sha, a docs URL, a spec file. */
  source: string;
  judged: boolean;
  /** Matrix rows this surface sends or documents. */
  operations: number;
  language?: string;
  package?: { system: string; name: string; version?: string; declaredVersion?: string; manifest: string };
  release?: ReleaseState;
  /** Why it was not judged: the first not-judged sentence about it. */
  notJudged?: string;
}

export interface FleetV1MatrixRow {
  family: string;
  verb: string;
  path: string;
  /** "GET /orders/{}". */
  shape: string;
  inReference: boolean;
  deprecated: boolean;
  presentIn: string[];
  missingIn: string[];
  notConfirmed: string[];
}

export interface FleetV1Finding {
  id: string;
  /** The producer kind ("missing-in-sdk", "verb-drift"), or "not-judged". */
  kind: string;
  /** The judged kind of a shown row. */
  judgedKind?: string;
  severity: Severity;
  title: string;
  detail: string;
  /** Route shapes: "GET /orders/{}". */
  operations: string[];
  /** View ids on the wrong side, or the one unread surface. */
  surfaces: string[];
  evidence: FleetV1Evidence[];
  blame?: string;
  fingerprint?: string;
  precision?: JudgedFinding["precision"];
  disposition: "shown" | "not-judged";
  shownSeverity?: Severity;
  fix?: { kind: string };
  /** Every kernel finding the row stands for: the shown ones (a cause head first), then the members grouped under a head. */
  kernels: Finding[];
}

export interface FleetV1 {
  schema: "lockstep.fleet/v1";
  title: string;
  generatedAt: string;
  /** What the matrix is compared with: a spec, the docs, the majority of SDKs, or nothing. */
  reference: "spec" | "docs" | "majority" | "none";
  surfaces: FleetV1Surface[];
  matrix: FleetV1MatrixRow[];
  findings: FleetV1Finding[];
  summary: {
    verdict: "no-drift" | "drift" | "cannot-judge";
    reason: string;
    /** The exit code of design 3.11: 0, 1 when a shown finding is at high or above, 2 when the run cannot judge. */
    exit: 0 | 1 | 2;
    operations: number;
    inEverySurface: number;
    findings: Record<Severity, number>;
  };
  notes: string[];
  /** The digest of the report.json this view was made from. */
  digest: string;
}

const AT_HIGH: ReadonlySet<Severity> = new Set(["critical", "high"]);

/** Families that could be judged: a surface was read and judged, and a reference was chosen. */
function judgedFamilies(report: Pick<JudgedReport, "matrix" | "references">): Set<string> {
  const withReference = new Set(report.references.map((reference) => reference.family));
  return new Set(report.matrix.columns.filter((column) => column.judged && column.kind !== "docs" && column.kind !== "spec" && withReference.has(column.family)).map((column) => column.family));
}

/**
 * The exit code of `org --depth judged` and `fleet` (design 3.11): 2 when the run is incomplete or no family could be
 * judged, 1 when a shown finding is at high or above, else 0. Also 2 when nothing is shown and a candidate was held back
 * by the show rule or the evidence check (review S1): the run declined to judge those, so it cannot say "no drift"
 * and a CI job that gates on 0 does not pass on a judgment that was never made.
 */
export function judgedExit(report: Pick<JudgedReport, "limits" | "matrix" | "references" | "findings">): 0 | 1 | 2 {
  if (!report.limits.complete || judgedFamilies(report).size === 0) return 2;
  if (report.findings.some((row) => row.disposition === "shown" && AT_HIGH.has(listedSeverity(row)))) return 1;
  const shown = report.findings.some((row) => row.disposition === "shown");
  return !shown && report.findings.some(isHeldBack) ? 2 : 0;
}

/**
 * The fleet view's exit code, which the fleet command returns: judgedExit, and 2 when a source could not be judged and
 * no finding is shown, since the run cannot say "no drift" while that source is in it (docs/fleet.md).
 */
function fleetExitOf(judged: 0 | 1 | 2, shown: number, unread: number): 0 | 1 | 2 {
  return judged === 0 && shown === 0 && unread > 0 ? 2 : judged;
}

/** View ids per family: a column's viewId, qualified with its family when two families use the same one. */
function viewIds(columns: readonly MatrixColumn[]): (family: string, name: string) => string {
  const families = new Map<string, Set<string>>();
  for (const column of columns) families.set(column.viewId, (families.get(column.viewId) ?? new Set()).add(column.family));
  const idOf = (column: MatrixColumn): string => ((families.get(column.viewId)?.size ?? 0) > 1 ? `${column.family || "api"}/${column.viewId}` : column.viewId);
  const byFamily = new Map<string, string>();
  for (const column of columns) {
    byFamily.set(`${column.family}\0${column.viewId}`, idOf(column));
    if (!byFamily.has(`${column.family}\0${column.surface}`)) byFamily.set(`${column.family}\0${column.surface}`, idOf(column));
  }
  // A name no column of the family knows (another producer's subject) is kept as written.
  return (family, name) => byFamily.get(`${family}\0${name}`) ?? name;
}

function shapeOf(key: string | undefined): string | undefined {
  const parsed = key ? parseOperationKey(key) : undefined;
  return parsed ? `${parsed.method} ${pathShape(parsed.path)}` : undefined;
}

/** A path relative to its source root. Evidence is relative already (seam convention b); a stray absolute path under the root is cut. */
function relativeTo(file: string | undefined, root: string | undefined): string | undefined {
  if (!file || !root || /^[a-z][a-z0-9+.-]*:\/\//i.test(file)) return file;
  const base = root.replace(/[\\/]+$/, "");
  return file.startsWith(`${base}/`) ? file.slice(base.length + 1) : file;
}

function viewEvidence(rows: readonly Evidence[], family: string, view: (family: string, name: string) => string, roots: ReadonlyMap<string, string>): FleetV1Evidence[] {
  const out: FleetV1Evidence[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const surface = view(family, row.source);
    const file = relativeTo(row.file, roots.get(surface));
    const where = row.anchor ?? row.excerpt;
    const item: FleetV1Evidence = { surface, ...(file ? { file } : {}), ...(row.line ? { line: row.line } : {}), ...(where ? { where } : {}) };
    const key = JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function surfaceRecord(report: JudgedReport): Map<string, OrgSurface> {
  const out = new Map<string, OrgSurface>();
  for (const family of report.facts.inventory.apis) for (const surface of family.surfaces) out.set(`${family.id}\0${surface.id}`, surface);
  return out;
}

/** The kernel finding of a not-judged line: what this PR itself says about a surface it could not read (design decision 3). */
function notJudgedKernel(row: NotJudged, viewId: string, evidence: readonly Evidence[]): Finding {
  return makeFinding({
    code: "LS-FLEET-NOT-JUDGED",
    tool: "fleet",
    kind: "not-judged",
    claim: notJudgedSentence(row),
    blame: "input",
    subject: viewId,
    evidence: evidence.length ? evidence.map((item) => ({ ...item, source: viewId })) : [{ class: "inferred", source: viewId, excerpt: row.detail || row.code }],
    severity: "info",
    confidence: "certain",
    anchors: [`reason:${row.code}`],
  });
}

/** The lockstep.fleet/v1 view the fleet criteria read. Pure: the same report gives the same view. */
export function toFleetV1(report: JudgedReport): FleetV1 {
  const view = viewIds(report.matrix.columns);
  const columnId = (column: MatrixColumn): string => view(column.family, column.viewId);
  const roots = new Map(report.matrix.columns.map((column) => [columnId(column), column.source]));
  const orgSurfaces = surfaceRecord(report);
  const byFingerprint = new Map(report.findings.map((row) => [row.finding.fingerprint, row]));

  // Not-judged lines: one per surface that could not be read. A row about a surface that was read, or about a whole
  // family, is a note: a not-judged line always names an unread source (FR-04).
  const unread = new Map<string, { family: string; id: string; rows: NotJudged[] }>();
  const notes: string[] = [];
  const judgedColumn = new Set(report.matrix.columns.filter((column) => column.judged).map((column) => `${column.family}\0${column.surface}`));
  for (const row of report.notJudged) {
    if (!row.surface || judgedColumn.has(`${row.family}\0${row.surface}`)) {
      notes.push(notJudgedSentence(row));
      continue;
    }
    const id = view(row.family, row.surface);
    const key = `${row.family}\0${id}`;
    const group = unread.get(key) ?? { family: row.family, id, rows: [] };
    group.rows.push(row);
    unread.set(key, group);
  }

  const surfaces: FleetV1Surface[] = report.matrix.columns.map((column) => {
    const id = columnId(column);
    const org = orgSurfaces.get(`${column.family}\0${column.surface}`);
    const why = unread.get(`${column.family}\0${id}`)?.rows[0];
    return {
      id,
      family: column.family,
      kind: column.kind,
      label: column.label,
      source: column.source,
      judged: column.judged,
      operations: report.matrix.rows.filter((row) => row.family === column.family && row.presentIn.includes(column.surface)).length,
      ...(org?.language ? { language: org.language } : {}),
      ...(org?.package ? { package: { system: org.package.system, name: org.package.name, ...(org.package.version ? { version: org.package.version } : {}), ...(org.package.declaredVersion ? { declaredVersion: org.package.declaredVersion } : {}), manifest: org.package.manifest } } : {}),
      ...(org?.release ? { release: org.release } : {}),
      ...(why && !column.judged ? { notJudged: notJudgedSentence(why) } : {}),
    };
  });

  const matrix: FleetV1MatrixRow[] = report.matrix.rows.map((row) => {
    const ids = (names: readonly string[]): string[] => names.map((name) => view(row.family, name));
    return { family: row.family, verb: row.verb, path: row.path, shape: `${row.verb} ${pathShape(row.path)}`, inReference: row.inReference, deprecated: row.deprecated, presentIn: ids(row.presentIn), missingIn: ids(row.missingIn), notConfirmed: ids(row.notConfirmed) };
  });

  // Shown findings, one row per family, producer kind and operation shape, in the report's order.
  const groups = new Map<string, JudgedFinding[]>();
  for (const row of report.findings) {
    if (row.disposition !== "shown") continue;
    const key = `${row.family}\0${row.finding.kind}\0${shapeOf(row.finding.operationKey) ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const findings: FleetV1Finding[] = [];
  for (const members of groups.values()) {
    const rows = [...members.filter((row) => row.members?.length), ...members.filter((row) => !row.members?.length)];
    const head = rows[0]!;
    const shape = shapeOf(head.finding.operationKey);
    const grouped = rows.flatMap((row) => (row.members ?? []).map((fingerprint) => byFingerprint.get(fingerprint)?.finding).filter((finding): finding is Finding => Boolean(finding)));
    const kernels = [...new Map([...rows.map((row) => row.finding), ...grouped].map((finding) => [finding.fingerprint, finding])).values()];
    const sentences = rows.map(findingSentence);
    findings.push({
      id: "",
      kind: head.finding.kind,
      judgedKind: head.kind,
      severity: worstSeverity(rows.map(listedSeverity)),
      title: sentences[0]!,
      detail: [...new Set(sentences)].join(" "),
      operations: shape ? [shape] : [],
      surfaces: [...new Set(rows.map((row) => view(row.family, row.surface)))],
      evidence: viewEvidence(rows.flatMap((row) => row.finding.evidence), head.family, view, roots),
      blame: head.finding.blame,
      fingerprint: head.finding.fingerprint,
      ...(head.precision ? { precision: head.precision } : {}),
      disposition: "shown",
      shownSeverity: listedSeverity(head),
      ...(head.fix ? { fix: { kind: head.fix.kind } } : {}),
      kernels,
    });
  }
  for (const group of [...unread.values()].sort((a, b) => byText(a.family, b.family) || byText(a.id, b.id))) {
    const evidence = group.rows.flatMap((row) => row.evidence);
    const kernels = [...new Map(group.rows.map((row) => notJudgedKernel(row, group.id, row.evidence)).map((finding) => [finding.fingerprint, finding])).values()];
    const sentences = [...new Set(group.rows.map(notJudgedSentence))];
    findings.push({
      id: "",
      kind: "not-judged",
      severity: "info",
      title: sentences[0]!,
      detail: sentences.join(" "),
      operations: [],
      surfaces: [group.id],
      evidence: viewEvidence(evidence.map((item) => ({ ...item, source: group.id })), group.family, view, roots),
      blame: "input",
      fingerprint: kernels[0]!.fingerprint,
      disposition: "not-judged",
      kernels,
    });
  }
  findings.forEach((row, index) => {
    row.id = `F${String(index + 1).padStart(2, "0")}`;
  });

  const shown = findings.filter((row) => row.disposition === "shown");
  // A source that could not be judged keeps the run from saying "no drift" (docs/fleet.md; main's fleet said
  // cannot-judge): with nothing shown, the view says cannot-judge and the command exits 2.
  const unreadIds = [...unread.values()].map((group) => group.id);
  const judged = judgedExit(report);
  // A stop or a missing reference keeps its own reason; otherwise an unread source, then the held-back count, says why.
  const undecidable = !report.limits.complete || judgedFamilies(report).size === 0;
  const exit = fleetExitOf(judged, shown.length, unreadIds.length);
  const verdict = exit === 2 ? "cannot-judge" : shown.length ? "drift" : "no-drift";
  const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, findings.filter((row) => row.severity === severity).length])) as Record<Severity, number>;
  const judgedByFamily = new Map<string, string[]>();
  for (const column of report.matrix.columns) if (column.judged && column.kind !== "docs" && column.kind !== "spec") judgedByFamily.set(column.family, [...(judgedByFamily.get(column.family) ?? []), column.surface]);
  const inEverySurface = report.matrix.rows.filter((row) => {
    const judged = judgedByFamily.get(row.family) ?? [];
    return judged.length > 0 && judged.every((surface) => row.presentIn.includes(surface));
  }).length;
  const firstReference = report.references[0]?.from.kind;
  const reference = !firstReference ? "none" : firstReference === "consensus" ? "majority" : firstReference.endsWith("docs") ? "docs" : "spec";

  return {
    schema: "lockstep.fleet/v1",
    title: report.facts.inventory.org,
    generatedAt: report.generatedAt,
    reference,
    surfaces,
    matrix,
    findings,
    summary: {
      verdict,
      reason: verdictReason({
        verdict,
        complete: report.limits.complete,
        ...(report.limits.stoppedBy ? { stoppedBy: report.limits.stoppedBy } : {}),
        shown: report.findings.filter((row) => row.disposition === "shown").length,
        high: report.findings.filter((row) => row.disposition === "shown" && AT_HIGH.has(listedSeverity(row))).length,
        held: report.findings.filter((row) => row.disposition === "hidden").length,
        heldBack: report.findings.filter(isHeldBack).length,
        // Named only when they are why the run cannot judge; a stop or a missing reference keeps its own reason.
        ...(exit === 2 && !undecidable && !shown.length && unreadIds.length ? { unread: unreadIds } : {}),
      }),
      exit,
      operations: report.matrix.rows.length,
      inEverySurface,
      findings: counts,
    },
    notes: [...new Set([...notes, ...VIEW_NOTES])],
    digest: report.digest,
  };
}
