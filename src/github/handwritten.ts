import type { SurfaceOperationPlan } from "../legacy-emit/plan.js";
import { oneLine } from "./sanitize.js";
import type { Change, ImpactReport } from "../impact.js";
import type { ApiIR } from "../ir.js";
import type { ProjectConfig } from "../project.js";
import { levelOfChanges, type BumpLevel } from "./bump.js";
import { explainChange, labelOf, subjectOf } from "./explain.js";
import type { HandwrittenTarget } from "./fleet.js";
import { sha256Hex, surfacePlanOf } from "./kit.js";
import { cell } from "./output.js";
import { itemTag, openItem, stateMarker, type IssueState, type OpenItem, type StoredChange } from "./handwritten-state.js";
import {
  findFieldRefs,
  findLiteralRefs,
  findOperationRefs,
  findTypeDeclaration,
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
 *   changed  changes to operations the SDK calls that its code must follow:
 *            only where the SDK models what changed (see sdkWork);
 *   removed  operations the SDK still calls that the spec no longer has.
 *
 * The report becomes one issue per SDK repository, updated in place. Changed
 * and removed items are carried in the issue from run to run, so a push with
 * an empty diff does not forget them (see handwritten-state.ts).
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
  /** Item key per change, for the checkbox a human ticks. Empty for `missing`. */
  keys: string[];
  /** Per change: true when it came from an earlier run, not from this diff. */
  carried: boolean[];
}

export interface ResolvedItem {
  item: OpenItem;
  why: string;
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
  /** What is still open, to be kept in the issue for the next run. */
  state: IssueState;
  /** Items from earlier runs that this run closed, and why. */
  resolved: ResolvedItem[];
  /** False when there was no spec diff, so this run could only carry and resolve earlier items. */
  hadDiff: boolean;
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

const SCHEMA_PATH = /^schema\.([^.]+)\.(.+)$/;
/** A field line that already lets the value be absent or null. */
const NULLISH = /\bnull\b|\bNone\b|Optional\[|\?\s*:|\bnil\b|\*\s*[A-Za-z_[]|\bundefined\b|omitempty/;
/** A field line that marks the field optional. */
const OPTIONAL = /\?\s*:|Optional\[|NotRequired\[|=\s*None\b|omitempty|\|\s*undefined|\*\s*[A-Za-z_[]/;

export type WorkVerdict =
  /** The SDK models what changed and does not handle the change yet. */
  | "needed"
  /** The SDK already handles it: the literal is gone, the field is nullable, the route is new. */
  | "handled"
  /** The SDK does not model this part of the API (an untyped body passed through), so it has nothing to change. */
  | "pass-through"
  /** There was no checkout to read. Listed, without file and line. */
  | "unknown";

export interface SdkWork {
  verdict: WorkVerdict;
  /** Where the change bites: a field declaration, an enum literal, the type that lacks a field. */
  refs: SourceRef[];
}

function fieldOf(change: Change | StoredChange): { typeName: string; field: string } | undefined {
  const schema = SCHEMA_PATH.exec(change.path);
  if (!schema) return undefined;
  const field = (schema[2] ?? "").split(".").slice(-1)[0]?.replace(/\[\]$/, "") ?? "";
  return field.length >= 2 ? { typeName: schema[1] ?? "", field } : undefined;
}

/**
 * Whether one spec change asks anything of this SDK's code. A text scan cannot
 * prove a change handled in general, so this answers only what it can read:
 * a removed enum value still spelled, a field still declared without null, a
 * declared type that lacks a new or newly required field. A change to an
 * operation itself (status, auth, deprecation) is always listed.
 */
export function sdkWork(change: Change | StoredChange, files: readonly ScannedFile[] | undefined): SdkWork {
  if (!files) return { verdict: "unknown", refs: [] };
  // The route was found at its new path or with its new method, so the SDK already moved.
  if (change.category === "path-change" || change.category === "method-change") return { verdict: "handled", refs: [] };
  const target = fieldOf(change);
  if (!target) return { verdict: "needed", refs: [] };
  const literal = (value: unknown): SourceRef[] => typeof value === "string" && value ? files.flatMap((file) => findLiteralRefs(file.file, file.text, value, 4)).slice(0, 8) : [];
  const fieldRefs = (): SourceRef[] => files.flatMap((file) => findFieldRefs(file.file, file.text, target.typeName, target.field, 3)).slice(0, 8);
  const declaration = files.map((file) => findTypeDeclaration(file.file, file.text, target.typeName)).find((ref) => ref !== undefined);
  const inDeclaration = (): SourceRef[] => fieldRefs().filter((ref) => ref.symbol === target.typeName);
  switch (change.category) {
    case "enum-removed": {
      const refs = literal(change.before);
      return refs.length ? { verdict: "needed", refs } : { verdict: declaration ? "handled" : "pass-through", refs: [] };
    }
    case "enum-added": {
      if (!declaration) return { verdict: "pass-through", refs: [] };
      return literal(change.after).length ? { verdict: "handled", refs: [] } : { verdict: "needed", refs: [declaration] };
    }
    case "nullable": {
      const refs = fieldRefs();
      if (!refs.length) return { verdict: "pass-through", refs: [] };
      return refs.some((ref) => NULLISH.test(ref.text)) ? { verdict: "handled", refs: [] } : { verdict: "needed", refs };
    }
    case "type-change":
    case "field-removed": {
      const refs = fieldRefs();
      return refs.length ? { verdict: "needed", refs } : { verdict: "pass-through", refs: [] };
    }
    case "field-added": {
      if (!declaration) return { verdict: "pass-through", refs: [] };
      return inDeclaration().length ? { verdict: "handled", refs: [] } : { verdict: "needed", refs: [declaration] };
    }
    case "required-added": {
      if (!declaration) return { verdict: "pass-through", refs: [] };
      const refs = inDeclaration();
      if (!refs.length) return { verdict: "needed", refs: [declaration] };
      return refs.some((ref) => OPTIONAL.test(ref.text)) ? { verdict: "needed", refs } : { verdict: "handled", refs: [] };
    }
    case "required-removed": {
      const refs = inDeclaration();
      if (!refs.length) return { verdict: "pass-through", refs: [] };
      return refs.some((ref) => OPTIONAL.test(ref.text)) ? { verdict: "handled", refs: [] } : { verdict: "needed", refs };
    }
    default:
      return { verdict: "needed", refs: [] };
  }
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
  /** Items still open from earlier runs, read from the issue. */
  carried?: readonly OpenItem[];
  /** Item keys a human ticked off in the issue. */
  ticked?: ReadonlySet<string>;
}

function asChange(change: StoredChange): Change {
  return { ...change, surfaces: [] };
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
  const ticked = inputs.ticked ?? new Set<string>();

  // operation id -> changes that reach it
  const reach = new Map<string, Change[]>();
  for (const change of changes) {
    const rows = change.category === "removed-operation" ? beforeRows : afterRows;
    for (const id of operationsHit(change, rows)) reach.set(id, [...(reach.get(id) ?? []), change]);
  }

  const located = new Map<string, SourceRef[]>();
  for (const row of afterRows) located.set(row.operationId, scanned ? implementationRefs(sources, afterRows, row, target.language) : []);
  const work = new Map<string, SdkWork>();
  const workOf = (change: Change | StoredChange): SdkWork => {
    const key = JSON.stringify([change.category, change.path, change.before ?? null, change.after ?? null]);
    let found = work.get(key);
    if (!found) {
      found = sdkWork(change, scanned ? sources : undefined);
      work.set(key, found);
    }
    return found;
  };

  const findings: HandwrittenFinding[] = [];
  const items = new Map<string, OpenItem>();
  const fromThisDiff = new Set<string>();
  const add = (item: OpenItem, current: boolean): void => {
    items.set(item.key, item);
    if (current) fromThisDiff.add(item.key);
  };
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
        keys: [],
        carried: [],
      });
      continue;
    }
    for (const change of hits) {
      if (change.category === "added-operation") continue;
      const verdict = workOf(change).verdict;
      if (verdict === "needed" || verdict === "unknown") add(openItem("changed", row.operationId, row.method.toUpperCase(), row.path, change), true);
    }
  }
  for (const row of beforeRows) {
    if (afterRows.some((other) => other.operationId === row.operationId)) continue;
    const refs = scanned ? implementationRefs(sources, beforeRows, row, target.language) : [];
    if (scanned && !refs.length) continue;
    for (const change of reach.get(row.operationId) ?? []) add(openItem("removed", row.operationId, row.method.toUpperCase(), row.path, change), true);
  }

  // Items from earlier runs stay open until the code or a human says otherwise.
  const resolved: ResolvedItem[] = [];
  for (const item of inputs.carried ?? []) {
    if (items.has(item.key)) continue;
    if (item.kind === "changed") {
      const row = afterRows.find((candidate) => candidate.operationId === item.operationId);
      if (!row) { resolved.push({ item, why: "the operation is no longer in the spec" }); continue; }
      if (scanned && !(located.get(row.operationId)?.length)) { resolved.push({ item, why: "the SDK no longer calls this operation" }); continue; }
      const verdict = workOf(item.change).verdict;
      if (verdict === "handled" || verdict === "pass-through") { resolved.push({ item, why: "the code now handles it" }); continue; }
    } else {
      if (afterRows.some((row) => row.method.toUpperCase() === item.method && row.path === item.path)) { resolved.push({ item, why: "the operation is back in the spec" }); continue; }
      if (scanned) {
        const needle = { operationId: item.operationId, method: item.method.toLowerCase(), path: item.path, names: [] };
        const comments = target.language === "python" ? "python" : "c";
        if (!sources.some((file) => findOperationRefs(file.file, file.text, needle, new Set(), { comments }).length)) {
          resolved.push({ item, why: "the SDK no longer calls it" });
          continue;
        }
      }
    }
    add(item, false);
  }
  // A tick means the change is done. A type change is listed under every operation that uses the
  // type, so one tick resolves it everywhere it is listed.
  const identity = (item: OpenItem): string => JSON.stringify([item.change.category, item.change.path, item.change.before ?? null, item.change.after ?? null]);
  const done = new Set([...items.values(), ...(inputs.carried ?? [])].filter((item) => ticked.has(item.key)).map(identity));
  for (const [key, item] of items) {
    if (!done.has(identity(item))) continue;
    items.delete(key);
    resolved.push({ item, why: "ticked off in the issue" });
  }

  // One finding per operation, from the items that are still open.
  const grouped = new Map<string, OpenItem[]>();
  for (const item of [...items.values()].sort((a, b) => a.key.localeCompare(b.key))) {
    const id = `${item.kind} ${item.operationId}`;
    grouped.set(id, [...(grouped.get(id) ?? []), item]);
  }
  // Within an operation: breaking first, then by change id, so the list reads like the pull request comment.
  const readingOrder = (a: OpenItem, b: OpenItem): number =>
    Number(b.change.kind === "breaking") - Number(a.change.kind === "breaking") || a.change.id.localeCompare(b.change.id) || a.key.localeCompare(b.key);
  for (const unordered of grouped.values()) {
    const rows = [...unordered].sort(readingOrder);
    const first = rows[0];
    if (!first) continue;
    const refs = first.kind === "changed"
      ? (located.get(first.operationId) ?? []).slice(0, 4)
      : scanned
        ? sources.flatMap((file) => findOperationRefs(file.file, file.text, { operationId: first.operationId, method: first.method.toLowerCase(), path: first.path, names: [] }, new Set(), { comments: target.language === "python" ? "python" : "c" })).slice(0, 4)
        : [];
    findings.push({
      kind: first.kind,
      operationId: first.operationId,
      method: first.method,
      path: first.path,
      breaking: first.kind === "removed" || rows.some((item) => item.change.kind === "breaking"),
      changes: rows.map((item) => asChange(item.change)),
      refs,
      refsAreNeighbours: false,
      detailRefs: first.kind === "changed" && scanned ? rows.flatMap((item) => workOf(item.change).refs).slice(0, 8) : [],
      keys: rows.map((item) => item.key),
      carried: rows.map((item) => !fromThisDiff.has(item.key)),
    });
  }

  const order: Record<FindingKind, number> = { removed: 0, changed: 1, missing: 2 };
  findings.sort((a, b) => Number(b.breaking) - Number(a.breaking) || order[a.kind] - order[b.kind] || a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const reaching = [...new Map(findings.flatMap((finding) => finding.changes).map((change) => [`${change.category}:${change.path}:${JSON.stringify(change.before ?? null)}:${JSON.stringify(change.after ?? null)}`, change])).values()];
  return {
    target,
    scanned,
    filesScanned: sources.length,
    truncated,
    operationsInSpec: afterRows.length,
    operationsFound: afterRows.filter((row) => (located.get(row.operationId)?.length ?? 0) > 0).length,
    findings,
    suggestedBump: levelOfChanges(reaching),
    state: { items: [...items.values()] },
    resolved: resolved.sort((a, b) => a.item.key.localeCompare(b.item.key)),
    hadDiff: report !== undefined,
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
  return `${report.target.label}: out of date with the ${oneLine(apiName)} API spec`;
}

function findingLine(finding: HandwrittenFinding, links: LinkContext): string[] {
  const head = `- \`${finding.method} ${oneLine(finding.path)}\` (\`${oneLine(finding.operationId)}\`)`;
  const lines: string[] = [];
  if (finding.kind === "missing") {
    const near = finding.refs[0];
    lines.push(`${head}${near ? `. No call found. Closest existing code: ${refLink(near, links)}` : ". No call found."}`);
    return lines;
  }
  const where = finding.refs.length ? ` at ${finding.refs.map((ref) => refLink(ref, links)).join(", ")}` : "";
  lines.push(`${head}${where}`);
  finding.changes.forEach((change, index) => {
    // A change id is an ordinal of one diff. One carried from an earlier run is not named by it.
    const id = finding.carried[index] ? "from an earlier spec change" : change.id;
    const key = finding.keys[index];
    lines.push(`  - [ ] ${change.kind === "breaking" ? "**Breaking.** " : ""}${cell(explainChange(change))} (${id})${key ? ` ${itemTag(key)}` : ""}`);
  });
  if (finding.detailRefs.length) {
    lines.push(`  - Also check: ${[...new Map(finding.detailRefs.map((ref) => [`${ref.file}:${ref.line}`, ref])).values()].map((ref) => refLink(ref, links)).join(", ")}`);
  }
  return lines;
}

/** The issue body. Deterministic: the same report gives the same text, so a rerun sends nothing. */
export function renderIssueBody(report: HandwrittenReport, spec: { name: string; version: string }, links: LinkContext = {}): string {
  const api = { name: oneLine(spec.name), version: oneLine(spec.version) };
  const removed = report.findings.filter((finding) => finding.kind === "removed");
  const changed = report.findings.filter((finding) => finding.kind === "changed");
  const missing = report.findings.filter((finding) => finding.kind === "missing");
  const lines: string[] = [issueMarker(report.target), ""];
  if (!report.findings.length) {
    lines.push(
      report.scanned
        ? `This SDK calls all ${report.operationsInSpec} operations in the ${api.name} spec (${api.version}), and no spec change is waiting on its code.`
        : `No spec change to the ${api.name} spec (${api.version}) is waiting on this SDK. Lockstep did not read its source.`,
      "",
      "Nothing to do. Lockstep closes this issue when it has nothing to report.",
      "",
      stateMarker(report.state),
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
    `| Changed operations this SDK must follow | ${changed.length} (${changed.filter((finding) => finding.breaking).length} breaking) |`,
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
    lines.push("### Changes this SDK must follow", "");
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
    "A change is listed only where this SDK models what changed: a field it declares, an enum value it spells, a type it defines. An SDK that passes a body through untyped has nothing to change for a new required field, so that is not listed.",
    "",
    "Changed and removed items stay open from one run to the next until the code shows them handled. Tick a box when one is done and the scan cannot tell: the next run drops it. This issue is updated in place on every run and closed when nothing is left.",
    "</details>",
    "",
    stateMarker(report.state),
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
