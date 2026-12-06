// Owner annotations (design PR 10 sections 3.7 and 4.1): a file the owner keeps that says a surface is out of scope,
// a finding is true but intended, or a finding is not true. Scope reasons change what is read; the others turn a
// finding into a fact row or hide it, and every matched annotation is exported as a label row.
//
// The file is .lockstep/annotations.yml (or .yaml, .json), not the design's .lockstep/fleet.yml: PR 8's train
// manifest (src/train/manifest.ts LEGACY_FLEET_FILES) already reads .lockstep/fleet.yml as a legacy train file.
import type { OrgInventory } from "../types.js";
import type { RepoView } from "../repo-view.js";
import type { JudgedReport } from "../report/model.js";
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

/** Unknown keys and unknown reasons throw with the allowed list. An annotation with neither surface, operation nor fingerprint throws. */
export function parseAnnotations(text: string, path: string): AnnotationFile {
  void text;
  void path;
  throw new Error("PR 10 stage J1 not built: parseAnnotations");
}

/** Looks in the org's ".github" repository, then in each surface repository, through PR 2's RepoView. Files are merged; a
 *  surface repository's own file wins for its surface. Never clones for this. */
export async function loadAnnotations(inventory: OrgInventory, views: (surfaceId: string) => Promise<RepoView | undefined>): Promise<AnnotationFile | undefined> {
  void inventory;
  void views;
  throw new Error("PR 10 stage J1 not built: loadAnnotations");
}

export interface AnnotationEffect {
  findings: JudgedFinding[];
  outOfScope: Array<{ surface: string; annotation: AppliedAnnotation }>;
}

export function applyAnnotations(findings: readonly JudgedFinding[], file: AnnotationFile, today: string): AnnotationEffect {
  void findings;
  void file;
  void today;
  throw new Error("PR 10 stage J1 not built: applyAnnotations");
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

export function annotationLabels(report: JudgedReport): { schema: "lockstep.annotation-labels/v1"; rows: AnnotationLabel[] } {
  void report;
  throw new Error("PR 10 stage J1 not built: annotationLabels");
}
