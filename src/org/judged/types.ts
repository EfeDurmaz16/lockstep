// The judged tier's own types (design PR 10 section 3.2): a candidate from an upstream layer, the wrapper that
// carries this PR's decision about it, the typed rows for what could not be judged, and what judgeInventory
// returns. Every finding stays a kernel Finding; the wrapper never changes its code, kind, blame, subject,
// operationKey or anchors, so fingerprints made by earlier layers stay valid for labels and baselines.
import type { Evidence, EvidenceClass, Finding, Severity } from "../../findings/index.js";
import type { OperationKey } from "../../match/key.js";
import type { ReadResult } from "../../read/index.js";
import type { AbstainCode } from "../../read/model.js";
import type { FixPlan } from "../fix/plan.js";
import type { JudgedKind } from "./kinds.js";
import type { FamilyReference } from "./reference.js";

/** A finding from an upstream layer, before any decision. */
export interface Candidate {
  finding: Finding;
  /** ApiFamily.id ("" for the only family). */
  family: string;
  /** OrgSurface.id ("<owner>/<repo>", "<owner>/<repo>#<dir>", or "local/<label>" in the fleet door); "docs" or "spec" for those sides. */
  surface: string;
  /** The reference operation, when the candidate is about one. Same text as finding.operationKey. */
  operationKey?: OperationKey;
  /** Producer detail this PR needs and the kernel finding cannot carry. */
  detail?:
    | { kind: "absence"; proof: import("../../read/claims/absence.js").AbsenceProof }
    | { kind: "request"; fact: import("../../read/model.js").RequestFact; referenceVerbs?: string[]; referencePath?: string }
    | { kind: "fact"; fact: import("../facts.js").OrgFact }
    | { kind: "docs"; page: string; anchor?: string; language?: string; executed: boolean }
    | { kind: "symbol"; symbol: string; left: string; right: string };
}

export type Disposition = "shown" | "fact" | "hidden" | "not-judged";
export type HiddenReason =
  | "kind-not-reliable" // the ledger has too few labels or the bar is not met
  | "severity-demoted-below-floor" // demoted under --min-severity
  | "contradicted-by-execution" // a proof test passed on the published SDK
  | "grouped-under-cause" // a member of a root-cause group; the head is shown instead
  | "baseline" // suppressed by lockstep-baseline.json (src/suppress)
  | "annotation-false-positive"
  | "evidence-incomplete"; // a side has no evidence item with a file and a line (FR-10)

export interface StaleArtifact {
  /** "sdk", "sdk-generator-input", "docs", "cli", "mcp", "spec". */
  role: string;
  /** OrgSurface.id, or "docs", "spec". */
  surface: string;
  /** What is behind, in words a person can check: "built from spec hash 3fa9c1 (file .stats.yml)". */
  what: string;
  /** A URL a person can open. */
  link: string;
  /** The side it is behind of. */
  against: { what: string; link: string };
}

export interface JudgedFinding {
  /** The unchanged kernel finding. */
  finding: Finding;
  kind: JudgedKind;
  family: string;
  surface: string;
  basis: "fact" | "finding";
  disposition: Disposition;
  hiddenBecause?: HiddenReason;
  /** Severity after the ledger and the kind cap. Present when disposition is "shown". */
  shownSeverity?: Severity;
  staleArtifact?: StaleArtifact;
  /** The ledger cell that allowed or refused it. Printed next to every shown finding. */
  precision?: { n: number; defect: number; point: number; lowerBound: number; evidenceClass: EvidenceClass; pooled: EvidenceClass[] };
  omission?: import("./omission.js").OmissionRuling;
  annotation?: import("./annotations.js").AppliedAnnotation;
  /** Fingerprint of the root-cause head this finding is grouped under, and for a head, its members. */
  cause?: string;
  members?: string[];
  fix?: FixPlan;
}

export type NotJudgedCode =
  | AbstainCode // PR 4's eleven reader reasons, unchanged
  | "no-reference" // no spec, no readable docs and fewer than two judged SDKs
  | "reference-too-thin" // the docs or consensus reference covers too little (PR 4 referenceCoverageMin)
  | "needs-sandbox" // the probe needs a key or a staging URL
  | "upstream-absent" // the producing layer is not built or returned nothing it could read
  | "budget"
  | "offline-miss";

/** Why something was not read. `side` splits the report section: the source's nature, our reader's limit, or missing input. */
export interface NotJudged {
  family: string;
  /** The surface that could not be judged. Absent for a row about the whole family (a probe that did not run). */
  surface?: string;
  /** ProbeDef.id, or the pipeline step ("read", "reference") that wrote the row. */
  probe: string;
  code: NotJudgedCode;
  side: "source" | "reader" | "input";
  detail: string;
  evidence: Evidence[];
}

/** The one place that splits the codes by side (design 3.2): the source's nature, the reader's limit, or missing input. */
export const NOT_JUDGED_SIDE: Readonly<Record<NotJudgedCode, NotJudged["side"]>> = Object.freeze({
  "generic-client": "source",
  graphql: "source",
  "binary-distribution": "source",
  "no-source-in-repo": "source",
  "dynamic-dispatch": "source",
  "build-time-generated": "source",
  "unsupported-language": "reader",
  "call-style-unread": "reader",
  "no-http-sites": "reader",
  timeout: "reader",
  "reader-failed": "reader",
  "upstream-absent": "reader",
  budget: "reader",
  "no-reference": "input",
  "reference-too-thin": "input",
  "needs-sandbox": "input",
  "offline-miss": "input",
});

export interface JudgedOptions {
  /** Extra references typed by the user. A spec path or URL, a docs URL or folder. */
  spec?: string[];
  docs?: string;
  /** Read-only by default (PR 5 policy). */
  sandbox?: { baseUrl: string; credential?: string; writes?: boolean };
  probe?: import("../probe.js").ProbeResult;
  /** Proofs run only in a container with no network (decision D4); no option runs published code on this machine. */
  prove: boolean;
  /** Default "low". */
  minSeverity?: Severity;
  baseline?: import("../../suppress/index.js").Baseline;
  annotations?: import("./annotations.js").AnnotationFile;
  /** Defaults 600_000, 60_000, 40. */
  /** readConcurrency: sources read at once (default 2, design 4.1); the reader's worker pool caps it again. */
  budget: { wallMs: number; readDeadlineMs: number; maxProofs: number; readConcurrency?: number };
  /** Injected for tests: a precision table instead of src/data/precision.json. */
  precision?: import("../../findings/precision.js").PrecisionTable;
}

/** Bumped when a disposition rule changes; printed in the header. */
export const JUDGE_VERSION = 1;

export const DEFAULT_JUDGED_BUDGET: JudgedOptions["budget"] = Object.freeze({ wallMs: 600_000, readDeadlineMs: 60_000, maxProofs: 40 });

/**
 * One column of the operation matrix: a surface of the family, or the docs or spec side. The fleet view prints
 * `viewId` ("sdk:<label>", "cli:<label>", "mcp:<label>", "docs", "spec"); the report keys rows by `surface`.
 */
export interface MatrixColumn {
  family: string;
  /** OrgSurface.id, or "docs", "spec". */
  surface: string;
  viewId: string;
  /** The typed label in the fleet door ("node"), else the language or the repository name; unique in the family. */
  label: string;
  kind: "sdk" | "cli" | "mcp" | "docs" | "spec";
  /** Read and judged (PR 4 isJudged); always true for the docs and spec sides that were read. */
  judged: boolean;
  /** Where it was read from, as typed or as a link: a local path, github:o/r#sha, a docs URL, a spec file. */
  source: string;
}

/**
 * One operation of a family: a reference operation, or a request a judged surface sends that the reference lacks.
 * Rows of the fleet view are these rows with `presentIn` and `missingIn` turned into view ids.
 */
export interface JudgedMatrixRow {
  family: string;
  /** The reference key ("GET /v1/orders/{id}"); for an operation only surfaces send, the first sender's key. */
  key: OperationKey;
  /** Upper case HTTP verb. */
  verb: string;
  /** Path template as the reference writes it (or the first sender, for an operation the reference lacks). */
  path: string;
  inReference: boolean;
  deprecated: boolean;
  /** MatrixColumn.surface values that send or document the operation. */
  presentIn: string[];
  /** Judged columns with an absence proof for it. */
  missingIn: string[];
  /** Judged columns that do not send it and have no proof: "not confirmed absent", never drift. */
  notConfirmed: string[];
}

export interface JudgedMatrix {
  columns: MatrixColumn[];
  /** Sorted by family, then path, then verb. */
  rows: JudgedMatrixRow[];
}

/** The run's limits as the report states them (design 3.10 `limits`, plus the two counts sections 4.1 and 4.9 ask for). */
export interface JudgedLimits {
  wallMs: number;
  reads: number;
  clones: number;
  proofs: number;
  complete: boolean;
  stoppedBy?: "budget" | "rate-limit" | "network";
  /** Candidates whose producer kind has no judged kind (KINDS): dropped and counted here, never shown. */
  noKind: number;
  /** Proof tests that passed on the published SDK: measured false positives, hidden as contradicted-by-execution. */
  passedUnexpectedly: number;
}

/** The ledger as the report prints it (design 3.10 `ledger`). */
export interface JudgedLedgerSummary {
  date: string;
  corpusHash: string;
  outputs?: string;
  reliable: Array<{ kind: JudgedKind; at: "high" | "medium"; n: number; defect: number; lowerBound: number }>;
  notYetReliable: Array<{ kind: JudgedKind; n: number; need: string }>;
}

/** Whether one probe ran for one family, for the method page and the limits. */
export interface ProbeRun {
  probe: string;
  family: string;
  ran: boolean;
  /** Why it did not run, when it did not. */
  why?: string;
  ms: number;
  candidates: number;
  notJudged: number;
}

/**
 * What judgeInventory returns: everything decided up to the dispositions, before fix plans, proofs, checks and the
 * score (buildJudgedReport adds those). `references` and `reads` are in-memory values for the fix planner; the
 * report keeps only their serializable summary.
 */
export interface JudgedCore {
  judgeVersion: number;
  references: FamilyReference[];
  /** One read per surface id, shared by every probe; absent for a surface that could not be cloned or read. */
  reads: ReadonlyMap<string, ReadResult>;
  /** Every candidate with its disposition. Shown first, then facts, then hidden; each group sorted by severity, kind, surface, operation. */
  findings: JudgedFinding[];
  notJudged: NotJudged[];
  matrix: JudgedMatrix;
  limits: JudgedLimits;
  ledger: JudgedLedgerSummary;
  probes: ProbeRun[];
}
