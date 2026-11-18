// Truth: labeled findings and the precision and recall they give per tool (design-pr1.md 4.6).
// Wire truth is frozen; surface truth is re-derived only by the relabel procedure in
// bench/data/labels/README.md. Measuring code: imports from src only the kernel.
import type { EvidenceClass, Finding, Severity, Tool } from "../../src/findings/index.js";
import type { Interval } from "../../src/stats/index.js";

/**
 * defect: the claim as stated holds and the owner should act on it.
 * true-not-defect: the claim as stated holds, but it is not a defect the owner cares about
 *   (an intentional omission, a benign behavior, a severity or framing that misleads).
 * false: the claim as stated does not hold, in whole or in part.
 */
export type LabelClass = "defect" | "true-not-defect" | "false";
export const LABEL_CLASSES: readonly LabelClass[] = ["defect", "true-not-defect", "false"];

/** Reference tools are scored next to Lockstep for comparison; they never enter precision.json. */
export type ReferenceTool = "oasdiff";
export type TruthTool = Tool | ReferenceTool;
export const REFERENCE_TOOLS: readonly ReferenceTool[] = ["oasdiff"];

/** Every given field must equal the finding's; anchor must be one of its anchors. Empty matches nothing. */
export interface FindingMatch {
  code?: string;
  kind?: string;
  operationKey?: string;
  subject?: string;
  anchor?: string;
  fingerprint?: string;
  /** A judged label holds for this severity only: the same change at another severity is unjudged. */
  severity?: Severity;
}

/** The part of a Finding truth reads. Kernel findings satisfy it; reference tools build it. */
export type ScoredFinding = Pick<Finding, "code" | "kind" | "blame" | "subject" | "operationKey" | "anchors" | "severity" | "evidenceClass" | "fingerprint"> & {
  tool: TruthTool;
};

export interface ExpectedFinding {
  /** Case-level outputs (a recorded verdict, no finding list) name expectations by id. */
  id: string;
  match: FindingMatch;
  class: "defect" | "true-not-defect";
  severity?: Severity;
  note?: string;
}

export interface JudgedFinding {
  match: FindingMatch;
  class: LabelClass;
  /** The judged finding's kind and evidence class when it was labeled (the cells use the shown finding's own). */
  kind: string;
  evidenceClass: EvidenceClass;
  note?: string;
}

export type CaseInputKind = "spec-pair" | "spec" | "kit-mutation" | "sdk" | "org" | "recorded-output";
export type Provenance = "planted" | "observed-live" | "recorded" | "labeled-diff";

export interface LabelCase {
  id: string;
  input: { kind: CaseInputKind; ref: string; sha256?: string; args?: string[] };
  /** Findings a correct tool must report. */
  expect: ExpectedFinding[];
  /** Findings a tool reported that were checked by hand, with the ruling. */
  judged: JudgedFinding[];
  provenance: Provenance;
  labeledBy: string;
  labeledAt: string;
  stratum?: "well-known" | "buyer";
  heldOut?: boolean;
}

/** The normalized form every data set is read into (bench/truth/datasets.ts). */
export interface LabelFile {
  schema: "bench.labels/v1";
  id: string;
  level: "wire" | "surface";
  tool: TruthTool;
  source: string;
  cases: LabelCase[];
}

/** The envelope every file under bench/data/labels carries, whatever its body. */
export interface LabelEnvelope {
  schema: "bench.labels/v1";
  id: string;
  level: "wire" | "surface";
  tool: TruthTool;
  /** Where the truth came from: evidence paths and the import script under bench/truth/import. */
  source: string;
  provenance: Provenance;
  labeledBy: string;
  labeledAt: string;
  /** Surface files only: the relabel procedure that may rewrite them (README.md). */
  relabel?: "surface-v1";
}

/** What a tool produced on one case: a finding list, or a recorded verdict per expectation. */
export interface TruthOutput {
  findings?: ScoredFinding[];
  /** ExpectedFinding.id to caught or not, when the evidence is a recorded verdict, not a finding list. */
  caught?: Record<string, boolean>;
  note?: string;
}

export interface KindCell {
  kind: string;
  evidenceClass: EvidenceClass;
  n: number;
  defect: number;
  trueNotDefect: number;
  false: number;
  lowerBound: number;
}

export interface ToolScore {
  tool: TruthTool;
  dataset: string;
  level: "wire" | "surface";
  mode: "recorded" | "live";
  /** findings: outputs are finding lists matched to labels; verdicts: outputs are recorded caught or missed per case. */
  basis: "findings" | "verdicts" | "mixed";
  cases: number;
  ran: number;
  expected: number;
  found: number;
  recall: number;
  recallInterval: Interval;
  expectedDefect: number;
  foundDefect: number;
  /** Found expectations whose severity matched the label (when the label names one). */
  severityRight: number;
  severityLabeled: number;
  judgedShown: number;
  defect: number;
  trueNotDefect: number;
  false: number;
  /** defect / judgedShown with the Wilson interval. */
  precisionDefect: Interval;
  /** (defect + trueNotDefect) / judgedShown: how often a shown claim holds, defect or not. */
  precisionTrue: Interval;
  /** Shown findings with no label: never counted as correct. */
  unjudged: number;
  byKind: KindCell[];
  /** False when the set re-scores truth another set already exports (the combined Acme pair). */
  inPrecision: boolean;
  /** Cases with no output (not recorded, or not runnable in this mode). */
  notRun: string[];
  notes: string[];
}
