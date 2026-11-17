import type { SurfaceOperationPlan } from "../generate.js";
import type { Change, ImpactReport } from "../impact.js";
import type { ApiIR } from "../ir.js";
import type { ProjectConfig } from "../project.js";
import { levelOfChanges, type BumpLevel } from "./bump.js";
import { explainChange, labelOf, subjectOf } from "./explain.js";
import type { HandwrittenTarget } from "./fleet.js";
import { sha256Hex, surfacePlanOf } from "./kit.js";
import { cell } from "./output.js";
import {
  findFieldRefs,
  findLiteralRefs,
  findOperationRefs,
  readSources,
  SOURCE_EXTENSIONS,
  type OperationNeedle,
  type ScannedFile,
  type SourceRef,
} from "./scan.js";
import { operationsHit } from "./sdk-impact.js";
import { marker } from "./upsert.js";

/**
 * A hand-written SDK cannot be regenerated, and a guessed code fix in someone
 * else's repository would be wrong often enough to cost trust. So for these
 * SDKs Lockstep reports, with file and line:
 *
 *   missing  operations in the spec that the SDK never calls;
 *   changed  operations the SDK does call that this spec change touches;
 *   removed  operations the SDK still calls that the spec no longer has.
 *
 * The report becomes one issue per SDK repository, updated in place.
 */

export type FindingKind = "missing" | "changed" | "removed";

export interface HandwrittenFinding {
  kind: FindingKind;
  operationId: string;
  method: string;
  path: string;
  breaking: boolean;
  /** The changes behind a `changed` or `removed` finding, or the one that added a `missing` operation. */
  changes: Change[];
  /** Where the SDK implements or uses the operation. For `missing`, where its closest sibling lives. */
  refs: SourceRef[];
  /** True when `refs` point at a neighbouring operation because this one has no code yet. */
  refsAreNeighbours: boolean;
  /** Extra places a change bites: a field declaration, an enum literal. */
  detailRefs: SourceRef[];
}

export interface HandwrittenReport {
  target: HandwrittenTarget;
  /** False when there was no checkout to scan: the report then lists changes without file and line. */
  scanned: boolean;
  filesScanned: number;
  truncated: boolean;
  operationsInSpec: number;
  operationsFound: number;
  findings: HandwrittenFinding[];
  /** The bump this SDK needs for the changes that reach it. */
  suggestedBump: BumpLevel;
}

function needle(row: SurfaceOperationPlan, language: HandwrittenTarget["language"]): OperationNeedle {
  const names = language === "python"
    ? [row.raw.py, `${row.semantic.py.resource}.${row.semantic.py.method}`]
    : language === "go"
      ? [`${row.operationId.charAt(0).toUpperCase()}${row.operationId.slice(1)}`]
      : [row.raw.ts, `${row.semantic.ts.resource}.${row.semantic.ts.method}`];
  return { operationId: row.operationId, method: row.method.toLowerCase(), path: row.path, names: [...new Set(names)] };
}

function siblings(rows: readonly SurfaceOperationPlan[], row: SurfaceOperationPlan): Set<string> {
  return new Set(rows.filter((other) => other !== row && other.path === row.path).map((other) => other.method.toLowerCase()));
}

/** Only route matches prove an SDK implements an operation. A name match alone could be anything. */
function implementationRefs(files: readonly ScannedFile[], rows: readonly SurfaceOperationPlan[], row: SurfaceOperationPlan, language: HandwrittenTarget["language"]): SourceRef[] {
  const spec = needle(row, language);
  const others = siblings(rows, row);
  const refs: SourceRef[] = [];
  const comments = language === "python" ? "python" : "c";
  for (const file of files) refs.push(...findOperationRefs(file.file, file.text, { ...spec, names: [] }, others, { comments }));
  return refs;
}

function commonPrefix(a: string, b: string): number {
  const left = a.split("/");
  const right = b.split("/");
  let i = 0;
  while (i < left.length && i < right.length && left[i] === right[i]) i += 1;
  return i;
}

function detailRefsFor(files: readonly ScannedFile[], change: Change): SourceRef[] {
  const schema = /^schema\.([^.]+)\.(.+)$/.exec(change.path);
  const refs: SourceRef[] = [];
  if (change.category === "enum-removed" && typeof change.before === "string") {
    for (const file of files) refs.push(...findLiteralRefs(file.file, file.text, change.before, 4));
    return refs.slice(0, 8);
  }
  if (schema && ["nullable", "type-change", "field-removed", "required-removed"].includes(change.category)) {
    const field = (schema[2] ?? "").split(".").slice(-1)[0]?.replace(/\[\]$/, "") ?? "";
    if (field.length >= 3) for (const file of files) refs.push(...findFieldRefs(file.file, file.text, schema[1] ?? "", field, 3));
  }
  return refs.slice(0, 8);
}

export interface HandwrittenInputs {
  target: HandwrittenTarget;
  after: ApiIR;
  /** The spec before the change, with its diff. Absent on a plain freshness run. */
  before?: ApiIR;
  report?: ImpactReport;
  project?: ProjectConfig;
  /** Sources already read. Defaults to reading target.checkout. */
  files?: ScannedFile[];
}

export function scanHandwritten(inputs: HandwrittenInputs): HandwrittenReport {
  const { target, after, before, report, project } = inputs;
  let files = inputs.files;
  let truncated = false;
  if (!files && target.checkout) {
    const read = readSources(target.checkout, SOURCE_EXTENSIONS[target.language] ?? []);
    files = read.files;
    truncated = read.truncated;
  }
  const scanned = files !== undefined;
  const sources = files ?? [];
  const afterRows = surfacePlanOf(after, project);
  const beforeRows = before ? surfacePlanOf(before, project) : [];
  const changes = report?.changes ?? [];

  // operation id -> changes that reach it
  const reach = new Map<string, Change[]>();
  for (const change of changes) {
    const rows = change.category === "removed-operation" ? beforeRows : afterRows;
    for (const id of operationsHit(change, rows)) reach.set(id, [...(reach.get(id) ?? []), change]);
  }

  const located = new Map<string, SourceRef[]>();
  for (const row of afterRows) located.set(row.operationId, scanned ? implementationRefs(sources, afterRows, row, target.language) : []);

  const findings: HandwrittenFinding[] = [];
  for (const row of afterRows) {
    const refs = located.get(row.operationId) ?? [];
    const hits = reach.get(row.operationId) ?? [];
    if (scanned && !refs.length) {
      // No code for this operation. Point at the nearest operation that does have code.
      const neighbour = afterRows
        .filter((other) => other !== row && (located.get(other.operationId)?.length ?? 0) > 0)
        .sort((a, b) => commonPrefix(b.path, row.path) - commonPrefix(a.path, row.path))[0];
      const near = neighbour && commonPrefix(neighbour.path, row.path) > 1 ? (located.get(neighbour.operationId) ?? []).slice(0, 1) : [];
      findings.push({
        kind: "missing",
        operationId: row.operationId,
        method: row.method.toUpperCase(),
        path: row.path,
        breaking: false,
        changes: hits.filter((change) => change.category === "added-operation"),
        refs: near,
        refsAreNeighbours: near.length > 0,
        detailRefs: [],
      });
      continue;
    }
    const relevant = hits.filter((change) => change.category !== "added-operation");
    if (!relevant.length) continue;
    findings.push({
      kind: "changed",
      operationId: row.operationId,
      method: row.method.toUpperCase(),
      path: row.path,
      breaking: relevant.some((change) => change.kind === "breaking"),
      changes: relevant,
      refs: refs.slice(0, 4),
      refsAreNeighbours: false,
      detailRefs: scanned ? relevant.flatMap((change) => detailRefsFor(sources, change)).slice(0, 8) : [],
    });
  }
  for (const row of beforeRows) {
    if (afterRows.some((other) => other.operationId === row.operationId)) continue;
    const refs = scanned ? implementationRefs(sources, beforeRows, row, target.language) : [];
    if (scanned && !refs.length) continue;
    findings.push({
      kind: "removed",
      operationId: row.operationId,
      method: row.method.toUpperCase(),
      path: row.path,
      breaking: true,
      changes: reach.get(row.operationId) ?? [],
      refs: refs.slice(0, 4),
      refsAreNeighbours: false,
      detailRefs: [],
    });
  }

  const order: Record<FindingKind, number> = { removed: 0, changed: 1, missing: 2 };
  findings.sort((a, b) => Number(b.breaking) - Number(a.breaking) || order[a.kind] - order[b.kind] || a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const reaching = [...new Map(findings.flatMap((finding) => finding.changes).map((change) => [change.id, change])).values()];
  return {
    target,
    scanned,
    filesScanned: sources.length,
    truncated,
    operationsInSpec: afterRows.length,
    operationsFound: afterRows.filter((row) => (located.get(row.operationId)?.length ?? 0) > 0).length,
    findings,
    suggestedBump: levelOfChanges(reaching),
  };
}

export interface LinkContext {
  /** `https://github.com/acme/acme-python/blob/main` : prefix for file links, when known. */
  blobBase?: string;
  /** Link to the spec change (a commit or a pull request). */
  specUrl?: string;
  specLabel?: string;
}

function refLink(ref: SourceRef, links: LinkContext): string {
  const where = `${ref.file}:${ref.line}`;
  const label = ref.symbol ? `\`${where}\` (\`${ref.symbol}\`)` : `\`${where}\``;
  return links.blobBase ? `[${label}](${links.blobBase}/${ref.file}#L${ref.line})` : label;
}

export function issueMarker(target: HandwrittenTarget): string {
  return marker("sdk-drift", target.id);
}

export function issueTitle(report: HandwrittenReport, apiName: string): string {
  return `${report.target.label}: out of date with the ${apiName} API spec`;
}

function findingLine(finding: HandwrittenFinding, links: LinkContext): string[] {
  const head = `- \`${finding.method} ${finding.path}\` (\`${finding.operationId}\`)`;
  const lines: string[] = [];
  if (finding.kind === "missing") {
    const near = finding.refs[0];
    lines.push(`${head}${near ? `. No call found. Closest existing code: ${refLink(near, links)}` : ". No call found."}`);
    return lines;
  }
  const where = finding.refs.length ? ` at ${finding.refs.map((ref) => refLink(ref, links)).join(", ")}` : "";
  lines.push(`${head}${where}`);
  for (const change of finding.changes) {
    lines.push(`  - ${change.kind === "breaking" ? "**Breaking.** " : ""}${explainChange(change)} (${change.id})`);
  }
  if (finding.detailRefs.length) {
    lines.push(`  - Also check: ${[...new Map(finding.detailRefs.map((ref) => [`${ref.file}:${ref.line}`, ref])).values()].map((ref) => refLink(ref, links)).join(", ")}`);
  }
  return lines;
}

/** The issue body. Deterministic: the same report gives the same text, so a rerun sends nothing. */
export function renderIssueBody(report: HandwrittenReport, api: { name: string; version: string }, links: LinkContext = {}): string {
  const removed = report.findings.filter((finding) => finding.kind === "removed");
  const changed = report.findings.filter((finding) => finding.kind === "changed");
  const missing = report.findings.filter((finding) => finding.kind === "missing");
  const lines: string[] = [issueMarker(report.target), ""];
  if (!report.findings.length) {
    lines.push(
      `This SDK calls all ${report.operationsInSpec} operations in the ${api.name} spec (${api.version}), and the latest spec change does not touch any of them.`,
      "",
      "Nothing to do. Lockstep closes this issue when it has nothing to report.",
    );
    return `${lines.join("\n")}\n`;
  }
  lines.push(
    `Lockstep compared this SDK to the ${api.name} API spec (${api.version}). This SDK is hand-written, so Lockstep does not change its code. It lists what to change and where.`,
    "",
    "| | Count |",
    "| --- | --- |",
    `| Operations in the spec | ${report.operationsInSpec} |`,
    ...(report.scanned ? [`| Operations this SDK calls | ${report.operationsFound} |`] : []),
    `| Calls to removed operations | ${removed.length} |`,
    `| Changed operations this SDK calls | ${changed.length} (${changed.filter((finding) => finding.breaking).length} breaking) |`,
    ...(report.scanned ? [`| Missing operations | ${missing.length} |`] : []),
    `| Suggested version bump | ${report.suggestedBump} |`,
    "",
  );
  if (links.specUrl) lines.push(`Spec change: [${cell(links.specLabel ?? links.specUrl)}](${links.specUrl})`, "");
  if (!report.scanned) {
    lines.push("No checkout of this SDK was available, so there are no file and line references and missing operations are not listed. Add `checkout:` for this SDK in the fleet file to get them.", "");
  }
  if (removed.length) {
    lines.push("### Calls to operations the spec removed", "");
    for (const finding of removed) lines.push(...findingLine(finding, links));
    lines.push("");
  }
  if (changed.length) {
    lines.push("### Changed operations", "");
    for (const finding of changed) lines.push(...findingLine(finding, links));
    lines.push("");
  }
  if (missing.length) {
    lines.push("### Operations in the spec with no call in this SDK", "");
    for (const finding of missing.slice(0, 200)) lines.push(...findingLine(finding, links));
    if (missing.length > 200) lines.push(`- and ${missing.length - 200} more`);
    lines.push("");
  }
  lines.push(
    "<details><summary>How this was found</summary>",
    "",
    report.scanned
      ? `Lockstep read ${report.filesScanned} source files${report.truncated ? " (the scan stopped at its file limit, so some files were not read)" : ""} and looked for each operation's route as a string, with the HTTP method next to it. Comments and docstrings were skipped. An operation whose route a helper function assembles from parts can be reported as missing when it is not. Changes are named with the same ids as the spec pull request comment.`
      : "Lockstep listed the changes in the spec diff. It did not read this SDK's source.",
    "",
    "This issue is updated in place on every run and closed when nothing is left.",
    "</details>",
  );
  return `${lines.join("\n")}\n`;
}

/** Digest of what the report says, for the dry-run plan. */
export function reportDigest(report: HandwrittenReport): string {
  return sha256Hex(JSON.stringify(report.findings.map((finding) => [finding.kind, finding.operationId, finding.changes.map((change) => change.id), finding.refs.map((ref) => `${ref.file}:${ref.line}`)]))).slice(0, 16);
}

/** One line per finding for terminal output. */
export function formatHandwritten(report: HandwrittenReport): string[] {
  const lines: string[] = [];
  for (const finding of report.findings) {
    const where = finding.refs[0] ? `${finding.refs[0].file}:${finding.refs[0].line}` : "no code found";
    const what = finding.kind === "missing"
      ? `missing${finding.refsAreNeighbours ? ` (closest code ${where})` : ""}`
      : `${finding.kind} at ${where}: ${finding.changes.map((change) => `${change.id} ${labelOf(change)} ${subjectOf(change)}`).join("; ")}`;
    lines.push(`  ${finding.breaking ? "!" : "-"} ${finding.method} ${finding.path} ${what}`);
  }
  return lines;
}
