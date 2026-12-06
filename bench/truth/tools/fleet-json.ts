// Read-only adapter from the fleet view (`lockstep fleet --json`, schema lockstep.fleet/v1) to kernel findings,
// owned by bench (PR 10 moves it out of src/findings/legacy, which loses its fleet adapter with routes/fleet.ts).
// Two view shapes are read:
//   - a row that carries `kernels` (the PR 10 view): those kernel findings, unchanged;
//   - a row without it (the view of routes/fleet.ts): one kernel finding per surface on the wrong side, exactly
//     as the old adapter made them, so the fingerprints of the frozen labels keep matching recorded outputs.
// Measuring code: imports from src only the kernel.
import { makeFinding } from "../../../src/findings/fingerprint.js";
import { asArray, asObject, codePart, num, sentence, str } from "../../../src/findings/legacy/read.js";
import type { Blame, Confidence, EvidenceClass, Finding, Severity } from "../../../src/findings/index.js";

/** One evidence cell of a view row. */
export interface FleetViewEvidence {
  surface?: string;
  file?: string;
  line?: number;
  where?: string;
  anchor?: string;
}
/** One finding row of the view: the fields the criteria read, plus the PR 10 wrapper fields. */
export interface FleetViewRow {
  id?: string;
  kind?: string;
  severity?: string;
  title?: string;
  detail?: string;
  operations?: string[];
  surfaces?: string[];
  evidence?: FleetViewEvidence[];
  blame?: string;
  fingerprint?: string;
  /** PR 10: the kernel findings this row stands for (one per surface and operation). */
  kernels?: Finding[];
  disposition?: string;
  shownSeverity?: string;
  precision?: unknown;
  fix?: { kind?: string };
}
export interface FleetViewSurface {
  id: string;
  label?: string;
  judged?: boolean;
  /** As typed: a local path, github:owner/repo#ref, a docs URL or a spec file. */
  source?: string;
}
export interface FleetView {
  schema?: string;
  surfaces?: FleetViewSurface[];
  findings?: FleetViewRow[];
}

const SDK_KINDS = new Set(["missing-in-sdk", "verb-drift", "prefix-drift", "param-drift", "sdk-only"]);
const RELEASE_KINDS = new Set(["unreleased-changes", "stale-release", "not-published"]);
const INPUT_KINDS = new Set(["low-confidence", "not-judged"]);

function blameOf(kind: string): Blame {
  if (SDK_KINDS.has(kind) || RELEASE_KINDS.has(kind)) return "sdk";
  if (kind === "undocumented") return "docs";
  if (INPUT_KINDS.has(kind)) return "input";
  return "ambiguous";
}

function severity(value: unknown): Severity {
  return value === "high" || value === "medium" || value === "low" ? value : "info";
}

function confidenceOf(kind: string, evidenceClass: EvidenceClass): Confidence {
  if (kind === "low-confidence") return "low";
  return evidenceClass === "registry-fact" ? "high" : "medium";
}

/** The old conversion of one view row (routes/fleet.ts shape): one kernel finding per surface on the wrong side. */
export function legacyRowFindings(value: unknown, index: number): Finding[] {
  const row = asObject(value, `fleet finding ${index}`) as FleetViewRow & Record<string, unknown>;
  const kind = str(row.kind) ?? "unknown";
  const blame = blameOf(kind);
  // Release facts come from a package registry; everything else was read from source text.
  const evidenceClass: EvidenceClass = RELEASE_KINDS.has(kind) ? "registry-fact" : "static-lexical";
  const routes = Array.isArray(row.operations) ? row.operations.map((route) => String(route)).sort() : [];
  const evidence = (Array.isArray(row.evidence) ? row.evidence : []).map((item) => {
    const cell = asObject(item, `fleet finding ${index} evidence`);
    return {
      class: evidenceClass,
      source: str(cell.surface) ?? "fleet",
      ...(str(cell.file) ? { file: str(cell.file) } : {}),
      // Line 0 marks a spec route the reader could not place; it is not a line.
      ...(num(cell.line) ? { line: num(cell.line) } : {}),
      ...(str(cell.anchor) ? { anchor: str(cell.anchor) } : str(cell.where) ? { anchor: str(cell.where) } : {}),
    };
  });
  const surfaces = Array.isArray(row.surfaces) && row.surfaces.length ? row.surfaces.map((surface) => String(surface)) : ["fleet"];
  return surfaces.map((surface) => {
    // An undocumented route is the docs' defect, whatever SDK surfaces it was seen in.
    const subject = blame === "docs" ? "docs" : surface;
    return makeFinding({
      code: `LS-FLEET-${codePart(kind)}`,
      tool: "fleet",
      kind,
      claim: sentence(str(row.title), str(row.detail)),
      blame,
      subject,
      evidence: evidence.length ? evidence : [{ class: evidenceClass, source: surface }],
      severity: severity(row.severity),
      confidence: confidenceOf(kind, evidenceClass),
      anchors: [...routes.map((route) => `route:${route}`), ...(blame === "docs" ? [`seen-in:${surface}`] : [])],
    });
  });
}

function checkSchema(json: unknown): Record<string, unknown> {
  const doc = asObject(json, "fleet --json output");
  if (doc.schema !== "lockstep.fleet/v1") throw new Error(`fleet --json output must have schema lockstep.fleet/v1, got ${String(doc.schema)}`);
  return doc;
}

/** The kernel findings of one view row: its `kernels` when it carries them, else the old conversion. */
export function rowKernels(value: unknown, index: number): Finding[] {
  const row = value as FleetViewRow | undefined;
  if (row && typeof row === "object" && Array.isArray(row.kernels)) return row.kernels;
  return legacyRowFindings(value, index);
}

/**
 * The old adapter, unchanged in behavior on the routes/fleet.ts view: what `ToolRunner.findings("fleet", ...)` and
 * the recorded outputs of wire/fleet/findings read. On a PR 10 view each row gives its own kernel findings.
 */
export function fromFleetJson(json: unknown): Finding[] {
  const doc = checkSchema(json);
  return asArray(doc.findings, "fleet findings").flatMap((value, index) => rowKernels(value, index));
}

/** The view's rows, each with its kernel findings (the rows of fleet.ts truth units and the judged scorers). */
export function fleetViewRows(json: unknown): Array<{ row: FleetViewRow; kernels: Finding[] }> {
  const doc = checkSchema(json);
  return asArray(doc.findings, "fleet findings").map((value, index) => ({ row: value as FleetViewRow, kernels: rowKernels(value, index) }));
}

// ------------------------------------------------------------------------------------------------
// Subjects. Labels are claims about the pinned world, keyed by "<owner>/<repo>[#dir]" (design PR 10 7.4). A fleet
// run on local paths names a surface "local/<label>", "sdk:<label>" or by its path; the view's surfaces[].source
// and bench/data/corpus/fleets.lock.json turn that back into the repository.
// ------------------------------------------------------------------------------------------------

export interface PinnedSourceRow {
  label: string;
  repo: string;
  sha: string;
  dir?: string;
}
export interface PinnedOrgRow {
  org: string;
  stratum?: "well-known" | "buyer";
  heldOut?: boolean;
  docs?: string;
  sources: PinnedSourceRow[];
}

const REPO = /^[A-Za-z0-9][\w.-]*\/[\w.-]+$/;
/** A pinned tree in the bench cache: <cache>/sources/<owner>_<repo>@<sha> (bench/core/sources.ts). */
const CACHED = /(?:^|[\\/])([A-Za-z0-9-]+)_([\w.-]+)@([0-9a-f]{40})(?:[\\/](.*))?$/;

/** Language names a recorded run used for a label, and the pinned labels they stand for. */
const LABEL_ALIASES: Record<string, readonly string[]> = {
  ts: ["node", "typescript", "js"],
  js: ["node", "typescript"],
  typescript: ["node", "ts"],
  nodejs: ["node"],
  node: ["typescript", "js"],
  py: ["python"],
  python: ["py"],
  rb: ["ruby"],
  golang: ["go"],
  dotnet: ["csharp"],
  csharp: ["dotnet"],
};

const withDir = (repo: string, dir: string | undefined): string => {
  const clean = (dir ?? "").replace(/^[\\/]+|[\\/]+$/g, "").replace(/\\/g, "/");
  return clean ? `${repo}#${clean}` : repo;
};

/** The pinned source of a typed label: exact, without an "<org>-" or "<repo owner>-" prefix, or through LABEL_ALIASES. */
export function pinnedSourceOfLabel(org: PinnedOrgRow | undefined, label: string): PinnedSourceRow | undefined {
  if (!org) return undefined;
  const plain = label.replace(/^(sdk|cli|mcp|local)[:/]/, "");
  const owner = org.sources[0]?.repo.split("/")[0]?.toLowerCase();
  const prefix = [org.org.toLowerCase(), ...(owner ? [owner] : [])].find((name) => plain.toLowerCase().startsWith(`${name}-`));
  const names = [plain, ...(prefix ? [plain.slice(prefix.length + 1)] : [])];
  for (const name of names) {
    const hit = org.sources.find((source) => source.label === name) ?? (LABEL_ALIASES[name.toLowerCase()] ?? []).map((alias) => org.sources.find((source) => source.label === alias)).find(Boolean);
    if (hit) return hit;
  }
  return undefined;
}

/** "<owner>/<repo>[#dir]" of a source as typed or as a path into the bench cache; undefined when it names no repository. */
export function repoOfSource(source: string | undefined, org?: PinnedOrgRow): string | undefined {
  if (!source) return undefined;
  const github = /^github:([\w.-]+\/[\w.-]+)(?:#[^/]*)?(?:\/(.*))?$/.exec(source);
  if (github) return withDir(github[1]!, github[2]);
  const cached = CACHED.exec(source);
  if (cached) {
    const sha = cached[3]!;
    const pinned = org?.sources.find((row) => row.sha === sha);
    if (pinned) return withDir(pinned.repo, cached[4] ?? pinned.dir);
    return withDir(`${cached[1]}/${cached[2]}`, cached[4]);
  }
  return undefined;
}

export type SubjectMapper = (subject: string) => string;

/**
 * Maps a kernel subject to "<owner>/<repo>[#dir]": a repository stays itself; "local/<label>", "sdk:<label>" and a
 * typed label go through the view's surface of that label, its source and the pinned org; a path goes through its
 * cache name. "docs", "spec" and anything that names no pinned source come back unchanged.
 */
export function subjectMapper(view: FleetView | undefined, org: PinnedOrgRow | undefined): SubjectMapper {
  const surfaces = view?.surfaces ?? [];
  return (subject) => {
    if (subject === "docs" || subject === "spec") return subject;
    // "local/<label>" (the fleet door's subject) has the shape of a repository, so it is read as a label first.
    const typed = /^(?:local\/|(?:local|sdk|cli|mcp):)/.test(subject);
    if (!typed && REPO.test(subject.split("#")[0]!)) return subject;
    const label = subject.replace(/^(?:local\/|(?:local|sdk|cli|mcp):)/, "");
    const surface = surfaces.find((row) => row.label === label || row.id === subject || row.id === `sdk:${label}` || row.source === subject);
    const viaSource = repoOfSource(surface?.source ?? subject, org);
    if (viaSource) return viaSource;
    const pinned = pinnedSourceOfLabel(org, surface?.label ?? label);
    return pinned ? withDir(pinned.repo, pinned.dir) : subject;
  };
}
