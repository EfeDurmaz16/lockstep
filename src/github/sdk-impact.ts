import type { SurfaceOperationPlan } from "../generate.js";
import type { Change, ImpactReport } from "../impact.js";
import type { ApiIR, Operation } from "../ir.js";
import type { ProjectConfig } from "../project.js";
import { decideBump, type BumpDecision } from "./bump.js";
import { generateKit, surfaceOfFile, surfacePlanOf, type KitSurface } from "./kit.js";
import { legacyGoSymbols, legacyNames } from "../legacy-emit/adapter.js";
import { findOperationRefs, type OperationNeedle, type ScannedFile, type SourceRef } from "./scan.js";

/**
 * What a spec change does to each deliverable of the kit: which methods are
 * added, removed or changed, which files regenerate, and which docs examples
 * call an affected operation.
 */

export interface MethodImpact {
  operationId: string;
  /** The call a user writes, e.g. `client.customers.get` or `customers get`. */
  name: string;
  status: "added" | "removed" | "changed";
  breaking: boolean;
  /** Ids of the changes that reach this method. */
  changeIds: string[];
}

export interface FileImpact {
  file: string;
  status: "added" | "removed" | "changed";
  /** Lines added and removed, counted on a line-set basis. Cheap, and enough to size a change. */
  added: number;
  removed: number;
}

export interface SurfaceImpact {
  surface: KitSurface;
  methods: MethodImpact[];
  files: FileImpact[];
  /** Present for the three SDK languages. */
  bump?: BumpDecision;
}

export interface DocsExample {
  file: string;
  line: number;
  text: string;
  operationId: string;
  changeIds: string[];
  breaking: boolean;
  /** `kit` is the generated README and quickstarts; `repo` is the customer's own docs folder. */
  source: "kit" | "repo";
}

export interface SdkImpact {
  surfaces: SurfaceImpact[];
  docs: DocsExample[];
  /** Kit version before and after, when the SDKs release together as one kit. */
  kit: BumpDecision;
}

const SDK_SURFACES: readonly KitSurface[] = ["typescript", "python", "go"];
const METHOD_SURFACES: readonly KitSurface[] = ["typescript", "python", "go", "cli", "mcp"];

function operationsOf(api: ApiIR): Operation[] {
  return api.resources.flatMap((resource) => resource.operations);
}

function goName(change: Change | undefined, operationId: string): string {
  // #91 replaced sdk.go with the go/ module: change impact records the Go symbol
  // (`Orders.Get`) under the "go" surface, named from the surface plan, not the operationId.
  const hits = change?.surfaces.filter((surface) => surface.surface === "go") ?? [];
  const hit = hits.length === 1 ? hits[0] : undefined;
  return hit?.name ?? `${operationId.charAt(0).toUpperCase()}${operationId.slice(1)}`;
}

function methodName(surface: KitSurface, row: SurfaceOperationPlan, change?: Change, go?: ReadonlyMap<string, string>): string {
  switch (surface) {
    case "typescript": return `client.${row.semantic.ts.resource}.${row.semantic.ts.method}`;
    case "python": return `client.${row.semantic.py.resource}.${row.semantic.py.method}`;
    case "go": return go?.get(row.operationId) ?? goName(change, row.operationId);
    case "cli": return `${row.cli.resource} ${row.cli.command}`;
    case "mcp": return `${row.mcp.resource}.${row.mcp.verb}`;
    default: return row.operationId;
  }
}

/** Operation ids a change reaches, read off the surfaces the diff already computed. */
export function operationsHit(change: Change, rows: readonly SurfaceOperationPlan[]): string[] {
  const byRaw = new Map(rows.map((row) => [row.raw.ts, row.operationId]));
  const ids = new Set<string>();
  for (const hit of change.surfaces) {
    if (hit.surface !== "sdk.ts") continue;
    const id = byRaw.get(hit.name) ?? rows.find((row) => row.operationId === hit.name)?.operationId;
    if (id) ids.add(id);
  }
  if (!ids.size && change.operationId && rows.some((row) => row.operationId === change.operationId)) ids.add(change.operationId);
  return [...ids];
}

function lineDelta(before: string | undefined, after: string | undefined): { added: number; removed: number } {
  const left = new Map<string, number>();
  for (const line of (before ?? "").split("\n")) left.set(line, (left.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of (after ?? "").split("\n")) {
    const count = left.get(line) ?? 0;
    if (count > 0) left.set(line, count - 1);
    else added += 1;
  }
  let removed = 0;
  for (const count of left.values()) removed += count;
  return { added, removed };
}

export function diffFiles(before: Record<string, string>, after: Record<string, string>): FileImpact[] {
  const out: FileImpact[] = [];
  for (const file of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const a = before[file];
    const b = after[file];
    if (a === b) continue;
    out.push({
      file,
      status: a === undefined ? "added" : b === undefined ? "removed" : "changed",
      ...lineDelta(a, b),
    });
  }
  return out;
}

function needleFor(row: SurfaceOperationPlan): OperationNeedle {
  return {
    operationId: row.operationId,
    method: row.method.toLowerCase(),
    path: row.path,
    names: [
      `${row.semantic.ts.resource}.${row.semantic.ts.method}`,
      `${row.semantic.py.resource}.${row.semantic.py.method}`,
      row.raw.ts,
      row.raw.py,
    ].filter((name, index, all) => all.indexOf(name) === index),
  };
}

function siblingMethods(rows: readonly SurfaceOperationPlan[], row: SurfaceOperationPlan): Set<string> {
  return new Set(rows.filter((other) => other.path === row.path && other !== row).map((other) => other.method.toLowerCase()));
}

export interface SdkImpactInputs {
  before: ApiIR;
  after: ApiIR;
  report: ImpactReport;
  project?: ProjectConfig;
  /** Version the kit is at now. Defaults to the version the before-kit generates with. */
  currentVersion?: string;
  /** The customer's own docs pages, already read from disk. */
  docs?: ScannedFile[];
  /** Pre-generated kits, to avoid generating twice when the caller has them. */
  beforeFiles?: Record<string, string>;
  afterFiles?: Record<string, string>;
}

const DOC_KIT_FILE = /^(README\.md|AGENTS\.md|quickstart[^/]*|skills\/.*)$/;

export function computeSdkImpact(inputs: SdkImpactInputs): SdkImpact {
  const { before, after, report, project } = inputs;
  const beforeFiles = inputs.beforeFiles ?? generateKit(before, { project, ...(inputs.currentVersion ? { version: inputs.currentVersion } : {}) });
  const afterFiles = inputs.afterFiles ?? generateKit(after, { project, ...(inputs.currentVersion ? { version: inputs.currentVersion } : {}) });
  const beforeRows = surfacePlanOf(before, project);
  const afterRows = surfacePlanOf(after, project);
  // The Go method each side's kit carries, from its client model, by operation id.
  const beforeGo = legacyGoSymbols(legacyNames(before, project?.naming ? { naming: project.naming } : {}));
  const afterGo = legacyGoSymbols(legacyNames(after, project?.naming ? { naming: project.naming } : {}));
  const beforeIds = new Set(operationsOf(before).map((op) => op.id));
  const afterIds = new Set(operationsOf(after).map((op) => op.id));

  // operation id -> the changes that reach it
  const reach = new Map<string, Change[]>();
  for (const change of report.changes) {
    const rows = change.category === "removed-operation" ? beforeRows : afterRows;
    for (const id of operationsHit(change, rows)) {
      const list = reach.get(id) ?? [];
      list.push(change);
      reach.set(id, list);
    }
  }

  const files = diffFiles(beforeFiles, afterFiles).filter((file) => file.file !== "ir.json");
  const surfaces: SurfaceImpact[] = [];
  const currentVersion = inputs.currentVersion ?? releaseVersion(beforeFiles) ?? "0.1.0";
  for (const surface of [...METHOD_SURFACES, "docs", "release"] as KitSurface[]) {
    const methods: MethodImpact[] = [];
    if (METHOD_SURFACES.includes(surface)) {
      for (const [id, changes] of reach) {
        const removed = beforeIds.has(id) && !afterIds.has(id);
        const added = !beforeIds.has(id) && afterIds.has(id);
        const row = (removed ? beforeRows : afterRows).find((candidate) => candidate.operationId === id);
        if (!row) continue;
        methods.push({
          operationId: id,
          name: methodName(surface, row, changes[0], removed ? beforeGo : afterGo),
          status: added ? "added" : removed ? "removed" : "changed",
          breaking: changes.some((change) => change.kind === "breaking"),
          changeIds: changes.map((change) => change.id),
        });
      }
      methods.sort((a, b) => a.name.localeCompare(b.name));
    }
    const surfaceFiles = files.filter((file) => surfaceOfFile(file.file) === surface);
    const impact: SurfaceImpact = { surface, methods, files: surfaceFiles };
    if (SDK_SURFACES.includes(surface)) {
      const codeChanged = surfaceFiles.length > 0;
      impact.bump = decideBump(currentVersion, codeChanged || methods.length ? report.changes.filter((change) => methods.some((method) => method.changeIds.includes(change.id))) : [], codeChanged);
    }
    surfaces.push(impact);
  }

  const codeChanged = files.some((file) => surfaceOfFile(file.file) !== "release");
  const kit = decideBump(currentVersion, report.changes, codeChanged);

  // Docs examples: the generated pages as they stand today, plus the customer's own pages.
  const docs: DocsExample[] = [];
  const kitPages: ScannedFile[] = Object.entries(beforeFiles)
    .filter(([file]) => DOC_KIT_FILE.test(file))
    .map(([file, text]) => ({ file, text }));
  const scan = (pages: ScannedFile[], source: DocsExample["source"]): void => {
    for (const [id, changes] of reach) {
      const row = beforeRows.find((candidate) => candidate.operationId === id);
      if (!row) continue;
      const needle = needleFor(row);
      const siblings = siblingMethods(beforeRows, row);
      for (const page of pages) {
        for (const ref of findOperationRefs(page.file, page.text, needle, siblings)) {
          docs.push({
            file: ref.file,
            line: ref.line,
            text: ref.text,
            operationId: id,
            changeIds: changes.map((change) => change.id),
            breaking: changes.some((change) => change.kind === "breaking"),
            source,
          });
        }
      }
    }
  };
  scan(kitPages, "kit");
  scan(inputs.docs ?? [], "repo");
  docs.sort((a, b) => a.source.localeCompare(b.source) || a.file.localeCompare(b.file) || a.line - b.line);
  return { surfaces, docs: dedupeDocs(docs), kit };
}

function dedupeDocs(docs: DocsExample[]): DocsExample[] {
  const seen = new Map<string, DocsExample>();
  for (const doc of docs) {
    const key = `${doc.source}:${doc.file}:${doc.line}:${doc.operationId}`;
    if (!seen.has(key)) seen.set(key, doc);
  }
  return [...seen.values()];
}

/** The version a generated kit carries, read from its release manifest. */
export function releaseVersion(files: Record<string, string>): string | undefined {
  const raw = files["release-manifest.json"];
  if (!raw) return undefined;
  try {
    const version = (JSON.parse(raw) as { version?: unknown }).version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

export type { SourceRef };
