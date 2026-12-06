// Owner annotations (design PR 10 sections 3.7 and 4.1): a file the owner keeps that says a surface is out of scope,
// a finding is true but intended, or a finding is not true. Scope reasons change what is read; the others turn a
// finding into a fact row or hide it, and every matched annotation is exported as a label row.
//
// The file is .lockstep/annotations.yml (or .yaml, .json), not the design's .lockstep/fleet.yml: PR 8's train
// manifest (src/train/manifest.ts LEGACY_FLEET_FILES) already reads .lockstep/fleet.yml as a legacy train file.
import { isRecord } from "../../source/json.js";
import { parseYaml } from "../../source/yaml.js";
import type { OrgInventory } from "../types.js";
import type { RepoView } from "../repo-view.js";
import type { JudgedReport } from "../report/model.js";
import { judgedKindOf } from "./kinds.js";
import type { JudgedFinding } from "./types.js";

export type AnnotationReason =
  | "not-an-sdk"
  | "superseded-by"
  | "generic-client" // change what is in scope
  | "intentional"
  | "internal-endpoint"
  | "deprecated-endpoint" // true, not a defect
  | "false-positive"; // not true

export interface Annotation {
  reason: AnnotationReason;
  /** Which surface: "<owner>/<repo>" or "<owner>/<repo>#<dir>". Required for the three scope reasons. */
  surface?: string;
  /** An operation key, or a key with "*" for one path segment or "**" for the rest: "POST /v1/terminal/**". */
  operation?: string;
  /** A kernel fingerprint, for one exact finding. */
  fingerprint?: string;
  /** For "superseded-by": the surface that replaces it. */
  supersededBy?: string;
  /** At most 240 characters, shown in the report. */
  note?: string;
  /** ISO date; from this day the annotation no longer applies. */
  expires?: string;
}

export interface AnnotationFile {
  version: 1;
  annotations: Annotation[];
  /** Link to the file. */
  from?: string;
}

export interface AppliedAnnotation {
  reason: AnnotationReason;
  note?: string;
  from: string;
}

/** Where an annotation file is looked for, in order, in the org's ".github" repository and in each surface repository. */
export const ANNOTATION_FILES: readonly string[] = Object.freeze([".lockstep/annotations.yml", ".lockstep/annotations.yaml", ".lockstep/annotations.json"]);

const REASONS: readonly AnnotationReason[] = ["not-an-sdk", "superseded-by", "generic-client", "intentional", "internal-endpoint", "deprecated-endpoint", "false-positive"];
/** The reasons that change which surfaces are read. */
export const SCOPE_REASONS: ReadonlySet<AnnotationReason> = new Set(["not-an-sdk", "superseded-by", "generic-client"]);
/** The reasons that say a finding is true and not a defect: a fact row, and for a missing endpoint the owner-annotation omission. */
export const OMISSION_ANNOTATION_REASONS: ReadonlySet<AnnotationReason> = new Set(["intentional", "internal-endpoint", "deprecated-endpoint"]);
const ANNOTATION_KEYS = ["reason", "surface", "operation", "fingerprint", "supersededBy", "note", "expires"] as const;
const FILE_KEYS = ["version", "annotations"] as const;
const NOTE_MAX = 240;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const OPERATION = /^([A-Z]+) (\/\S*)$/;
const FINGERPRINT = /^lsf_[0-9a-f]{16}$/;


function validDate(text: string): boolean {
  if (!ISO_DATE.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

function annotationOf(raw: unknown, where: string): Annotation {
  if (!isRecord(raw)) throw new Error(`${where}: an annotation must be a mapping with the keys ${ANNOTATION_KEYS.join(", ")}`);
  for (const key of Object.keys(raw)) {
    if (!(ANNOTATION_KEYS as readonly string[]).includes(key)) throw new Error(`${where}: unknown key "${key}"; allowed: ${ANNOTATION_KEYS.join(", ")}`);
  }
  const text = (key: (typeof ANNOTATION_KEYS)[number]): string | undefined => {
    const value = raw[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string" && !(value instanceof Date)) throw new Error(`${where}: "${key}" must be text`);
    // YAML reads an unquoted 2027-01-01 as a date.
    const out = value instanceof Date ? value.toISOString().slice(0, 10) : value.trim();
    return out || undefined;
  };
  const reason = text("reason");
  if (!reason || !(REASONS as readonly string[]).includes(reason)) throw new Error(`${where}: reason "${reason ?? ""}" is not one of ${REASONS.join(", ")}`);
  const annotation: Annotation = { reason: reason as AnnotationReason };
  const surface = text("surface");
  const operation = text("operation");
  const fingerprint = text("fingerprint");
  const supersededBy = text("supersededBy");
  const note = text("note");
  const expires = text("expires");
  if (surface) annotation.surface = surface;
  if (operation) {
    if (!OPERATION.test(operation)) throw new Error(`${where}: operation "${operation}" must be "VERB /path", with "*" for one path segment or "**" for the rest`);
    annotation.operation = operation;
  }
  if (fingerprint) {
    if (!FINGERPRINT.test(fingerprint)) throw new Error(`${where}: fingerprint "${fingerprint}" is not a finding fingerprint (lsf_ and 16 hex digits)`);
    annotation.fingerprint = fingerprint;
  }
  if (supersededBy) annotation.supersededBy = supersededBy;
  if (note) {
    if (note.length > NOTE_MAX) throw new Error(`${where}: note is ${note.length} characters; at most ${NOTE_MAX}`);
    annotation.note = note;
  }
  if (expires) {
    if (!validDate(expires)) throw new Error(`${where}: expires "${expires}" is not a date (YYYY-MM-DD)`);
    annotation.expires = expires;
  }
  if (!surface && !operation && !fingerprint) throw new Error(`${where}: an annotation needs a surface, an operation or a fingerprint`);
  if (SCOPE_REASONS.has(annotation.reason) && !surface) throw new Error(`${where}: reason ${annotation.reason} needs a surface`);
  if (annotation.reason === "superseded-by" && !supersededBy) throw new Error(`${where}: reason superseded-by needs supersededBy (the surface that replaces it)`);
  return annotation;
}

/** Unknown keys and unknown reasons throw with the allowed list. An annotation with neither surface, operation nor fingerprint throws. */
export function parseAnnotations(text: string, path: string): AnnotationFile {
  let root: unknown;
  try {
    root = /\.json$/i.test(path) || text.trimStart().startsWith("{") ? JSON.parse(text) : parseYaml(text);
  } catch (error) {
    throw new Error(`${path}: not valid ${/\.json$/i.test(path) ? "JSON" : "YAML"}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
  if (!isRecord(root)) throw new Error(`${path}: the file must be a mapping with the keys ${FILE_KEYS.join(", ")}`);
  for (const key of Object.keys(root)) {
    if (!(FILE_KEYS as readonly string[]).includes(key)) throw new Error(`${path}: unknown key "${key}"; allowed: ${FILE_KEYS.join(", ")}`);
  }
  if (root.version !== undefined && root.version !== 1) throw new Error(`${path}: version must be 1`);
  if (!Array.isArray(root.annotations)) throw new Error(`${path}: "annotations" must be a list`);
  return { version: 1, annotations: root.annotations.map((raw, index) => annotationOf(raw, `${path}: annotation ${index + 1}`)), from: path };
}

/** Whether the annotation is still in force on `today` (YYYY-MM-DD): from its expiry day on, it no longer applies. */
export function annotationActive(annotation: Annotation, today: string): boolean {
  return annotation.expires === undefined || today < annotation.expires;
}

const hole = (segment: string): string => (/^\{[^}]*\}$/.test(segment) ? "{}" : segment);

/** "POST /v1/terminal/**" against an operation key: "*" is one path segment, "**" the rest; hole names do not matter. */
export function operationMatches(pattern: string, operationKey: string): boolean {
  const want = OPERATION.exec(pattern.trim());
  const have = OPERATION.exec(operationKey.trim());
  if (!want || !have || want[1] !== have[1]) return false;
  const left = want[2]!.split("/").filter(Boolean).map(hole);
  const right = have[2]!.split("/").filter(Boolean).map(hole);
  for (let index = 0; index < left.length; index += 1) {
    const segment = left[index]!;
    if (segment === "**") return true;
    if (index >= right.length) return false;
    if (segment !== "*" && segment !== right[index]) return false;
  }
  return left.length === right.length;
}

/** Every selector the annotation names must match: surface, operation (glob) and fingerprint. */
export function annotationMatches(annotation: Annotation, target: { surface: string; operationKey?: string; fingerprint: string }): boolean {
  if (annotation.surface !== undefined && annotation.surface !== target.surface) return false;
  if (annotation.fingerprint !== undefined && annotation.fingerprint !== target.fingerprint) return false;
  if (annotation.operation !== undefined && (target.operationKey === undefined || !operationMatches(annotation.operation, target.operationKey))) return false;
  return annotation.surface !== undefined || annotation.operation !== undefined || annotation.fingerprint !== undefined;
}

async function readFile(view: RepoView): Promise<AnnotationFile | undefined> {
  for (const path of ANNOTATION_FILES) {
    const text = await view.read(path);
    if (text !== undefined) return parseAnnotations(text, view.link(path));
  }
  return undefined;
}

/** Looks in the org's ".github" repository, then in each surface repository, through PR 2's RepoView. Files are merged; a
 *  surface repository's own file wins for its surface. Never clones for this. The org's repository is asked for as
 *  "<login>/.github", once per login. */
export async function loadAnnotations(inventory: OrgInventory, views: (surfaceId: string) => Promise<RepoView | undefined>): Promise<AnnotationFile | undefined> {
  const orgFiles: AnnotationFile[] = [];
  for (const login of [...inventory.logins].sort()) {
    const view = await views(`${login}/.github`);
    const file = view ? await readFile(view) : undefined;
    if (file) orgFiles.push(file);
  }
  const own = new Map<string, AnnotationFile>();
  for (const family of inventory.apis) {
    for (const surface of family.surfaces) {
      if (own.has(surface.id)) continue;
      const view = await views(surface.id);
      const file = view ? await readFile(view) : undefined;
      // An annotation in a surface repository's file is about that surface unless it names another one.
      if (file) own.set(surface.id, { ...file, annotations: file.annotations.map((annotation) => ({ ...annotation, surface: annotation.surface ?? surface.id })) });
    }
  }
  if (!orgFiles.length && !own.size) return undefined;
  const annotations: Annotation[] = [];
  const seen = new Set<string>();
  const add = (annotation: Annotation): void => {
    const key = JSON.stringify(annotation);
    if (seen.has(key)) return;
    seen.add(key);
    annotations.push(annotation);
  };
  for (const file of orgFiles) for (const annotation of file.annotations) if (annotation.surface === undefined || !own.has(annotation.surface)) add(annotation);
  for (const surface of [...own.keys()].sort()) for (const annotation of own.get(surface)!.annotations) add(annotation);
  const links = [...new Set([...orgFiles, ...own.values()].map((file) => file.from).filter((link): link is string => Boolean(link)))];
  return { version: 1, annotations, ...(links.length ? { from: links.join(" and ") } : {}) };
}

export interface AnnotationEffect {
  findings: JudgedFinding[];
  outOfScope: Array<{ surface: string; annotation: AppliedAnnotation }>;
}

function applied(annotation: Annotation, file: AnnotationFile): AppliedAnnotation {
  return { reason: annotation.reason, ...(annotation.note ? { note: annotation.note } : {}), from: file.from ?? "annotations" };
}

/**
 * Applies the annotations in force on `today`. A scope annotation puts its surface out of scope: the surface is listed in
 * outOfScope and its findings are dropped (the pipeline does not read such a surface at all). Otherwise the first
 * annotation that matches a finding decides: false-positive hides it; intentional, internal-endpoint and
 * deprecated-endpoint make it a fact row, and a missing endpoint also gets the owner-annotation omission ruling.
 */
export function applyAnnotations(findings: readonly JudgedFinding[], file: AnnotationFile, today: string): AnnotationEffect {
  const active = file.annotations.filter((annotation) => annotationActive(annotation, today));
  const scope = active.filter((annotation) => SCOPE_REASONS.has(annotation.reason) && annotation.surface !== undefined);
  const outOfScope = scope.map((annotation) => ({ surface: annotation.surface!, annotation: applied(annotation, file) }));
  const dropped = new Set(outOfScope.map((row) => row.surface));
  const rules = active.filter((annotation) => !SCOPE_REASONS.has(annotation.reason));
  const out: JudgedFinding[] = [];
  for (const finding of findings) {
    if (dropped.has(finding.surface)) continue;
    const target = { surface: finding.surface, ...(finding.finding.operationKey ? { operationKey: finding.finding.operationKey } : {}), fingerprint: finding.finding.fingerprint };
    const hit = rules.find((annotation) => annotationMatches(annotation, target));
    if (!hit) {
      out.push(finding);
      continue;
    }
    const annotation = applied(hit, file);
    if (hit.reason === "false-positive") {
      out.push({ ...finding, disposition: "hidden", hiddenBecause: "annotation-false-positive", annotation });
      continue;
    }
    const key = finding.finding.operationKey;
    const missing = judgedKindOf(finding.finding) === "endpoint-missing-in-sdk" && key !== undefined;
    const { hiddenBecause: _hidden, shownSeverity: _severity, ...rest } = finding;
    void _hidden;
    void _severity;
    out.push({
      ...rest,
      disposition: "fact",
      annotation,
      ...(missing
        ? { omission: { reason: "owner-annotation" as const, detail: `the owner's annotation says ${key} is left out on purpose (${hit.reason})${hit.note ? `: ${hit.note}` : ""}`, evidence: [{ class: "declared" as const, source: "annotation", ...(file.from ? { file: file.from } : {}), excerpt: `${hit.reason}${hit.operation ? ` ${hit.operation}` : ""}${hit.note ? `: ${hit.note}` : ""}` }] } }
        : {}),
    });
  }
  return { findings: out, outOfScope };
}

/** The annotations that matched a candidate, as label rows a bench import can read. Plain JSON, no bench type. */
export interface AnnotationLabel {
  org: string;
  kind: string;
  subject: string;
  operationKey?: string;
  fingerprint: string;
  class: "true-not-defect" | "false";
  reason: AnnotationReason;
  from: string;
}

/** One row per finding an annotation decided; the kind is the producer's (labels are keyed by it). Sorted by fingerprint. */
export function annotationLabels(report: JudgedReport): { schema: "lockstep.annotation-labels/v1"; rows: AnnotationLabel[] } {
  const rows: AnnotationLabel[] = [];
  for (const judged of report.findings) {
    const annotation = judged.annotation;
    if (!annotation || SCOPE_REASONS.has(annotation.reason)) continue;
    rows.push({
      org: report.facts.inventory.org,
      kind: judged.finding.kind,
      subject: judged.finding.subject,
      ...(judged.finding.operationKey ? { operationKey: judged.finding.operationKey } : {}),
      fingerprint: judged.finding.fingerprint,
      class: annotation.reason === "false-positive" ? "false" : "true-not-defect",
      reason: annotation.reason,
      from: annotation.from,
    });
  }
  rows.sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0));
  return { schema: "lockstep.annotation-labels/v1", rows };
}
