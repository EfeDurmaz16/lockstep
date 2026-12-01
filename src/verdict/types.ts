/**
 * The verdict: what a run proved per operation and subject, which findings fail it, and the
 * report built from it. Types only.
 */
import type { Blame, Finding, Tool } from "../findings/types.js";
import type { PrecisionCell, PrecisionTable } from "../findings/precision.js";
import type { Baseline } from "../suppress/baseline.js";
import type { Digest } from "../source/document.js";
import type { SafetyPolicy, TeardownReport } from "../targets/types.js";
import type { NotProvable, SubjectCall, SubjectId, SubjectResult } from "../subjects/types.js";
import type { JudgedCall, JudgeStage, StageState } from "../judge/types.js";
import type { BudgetReport, CheckPlan, RunManifest } from "../engine/types.js";
import type { SelfTestReport } from "../selftest/types.js";
import type { CrossTable } from "./cross.js";

export type CellState = "proven" | "failed" | "error-path-only" | "not-implemented" | "not-provable" | "not-run";

export interface CoverageCell {
  operationKey: string;
  subject: SubjectId;
  state: CellState;
  /** Calls made or attempted for the pair. */
  cases: number;
  /** Added to DESIGN 3.9: how many of them have `JudgedCall.proven`. The provability index reads it. */
  proven: number;
  /** Added to DESIGN 3.9: at least one call of the pair went through the judge. */
  judged: boolean;
  stages: Partial<Record<JudgeStage, StageState>>;
  reason?: NotProvable;
  detail?: string;
}

export interface OperationRow {
  /** OperationKey */
  operation: string;
  operationId?: string;
  /** proven: every subject of the run is proven. partial: some are. */
  status: "proven" | "partial" | "failed" | "not-provable" | "omitted";
  /** 1 with two or more proven cases, 0.5 with one, 0 with none (the weakest subject counts). */
  provability: 0 | 0.5 | 1;
  /** Every subject of the run. `proven` (added to DESIGN 3.9) is the number of proven calls; `reason` is a NotProvable word when one applies. */
  subjects: Array<{ subject: SubjectId; status: CellState; judged: boolean; cases: number; proven: number; reason?: string }>;
}

export interface CoverageSummary {
  operations: number;
  proven: number;
  partial: number;
  failed: number;
  notProvable: number;
  omitted: number;
  provabilityIndex: number;
  bySubject: Record<SubjectId, { proven: number; judged: number; notProvable: number }>;
}

/** One call of a run as `buildCoverage` reads it. */
export interface CoverageCall {
  subject: SubjectId;
  call: SubjectCall;
  result: SubjectResult;
  judged?: JudgedCall;
}

/** What `buildCoverage` returns (DESIGN writes it as ReturnType<typeof buildCoverage>). */
export interface Coverage {
  operations: OperationRow[];
  cells: CoverageCell[];
  summary: CoverageSummary;
}

export interface Verdict {
  schema: "lockstep.check/v3";
  tool: Tool;
  result: "pass" | "fail" | "cannot-judge";
  ok: boolean;
  /** Every shown finding: gating first, then advisory. All are kernel Findings with an operationKey. */
  findings: Finding[];
  /** Fingerprints of the findings that fail the run. */
  gating: string[];
  /** Blame input, standin or lockstep: engine health, never the buyer's failure. */
  quarantined: Finding[];
  baselined: Finding[];
  /** Baselined, past `expires`; also in findings and gating. */
  expired: Finding[];
  operations: OperationRow[];
  coverage: CoverageSummary;
  budget: BudgetReport;
  run: RunManifest;
  selfTest?: SelfTestReport;
  /** What was not proven and why, one line each. */
  notes: string[];
  /** Added to DESIGN 3.9: why nothing could be judged. Set exactly when `result` is "cannot-judge". */
  cannotJudge?: string;
  /** `check --published` with two or more packages: where the packages differ from each other on the same calls (src/verdict/cross.ts). */
  cross?: CrossTable;
}

/**
 * Added to DESIGN 3.9. What the control said for the call a finding came from, as the gating rule
 * reads it. "not-needed": the target always gives the same answer (stand-in, replay), or the
 * finding does not depend on a call.
 */
export type ControlState = "accepted" | "rejected" | "not-sent" | "not-needed";

/** What `buildVerdict` takes. */
export interface VerdictInput {
  plan: CheckPlan;
  findings: Finding[];
  coverage: Coverage;
  manifest: RunManifest;
  baseline: Baseline;
  today: string;
  selfTest?: SelfTestReport;
  /**
   * Added to DESIGN 3.9. The control's result per finding, keyed by the fingerprint the judge gave
   * the finding (before findings are merged by cause). A fingerprint that is not listed reads as
   * "not-needed". When one fingerprint came from several calls the engine lists the best result.
   */
  controls?: Readonly<Record<string, ControlState>>;
  /** Added to DESIGN 3.9. Tier per code that replaces the table's (`--evolve=gate` makes LS-DEC-FORWARD-COMPAT gating). */
  tiers?: Readonly<Record<string, "gating" | "advisory">>;
  /** Added to DESIGN 3.9. The command that ran. Default: the tool of the first finding, else "check". */
  tool?: Tool;
  /** Added to DESIGN 3.9. Set by the engine when the run could not judge anything (the target is unreachable, no subject loaded). */
  cannotJudge?: string;
}

/* ---------------------------------------------------------------- export */

export type ExportKind = "vitest" | "pytest" | "go-test" | "curl";

export interface ExportedTest {
  kind: ExportKind;
  path: string;
  text: string;
  runWith: string;
}

/* ---------------------------------------------------------------- report */

export interface AccessReportFinding {
  finding: Finding;
  precision?: PrecisionCell;
  exported?: ExportedTest[];
}

export interface AccessReport {
  schema: "lockstep.access-report/v1";
  title: string;
  generatedAt: string;
  lockstep: string;
  /** `policy` is absent for a run that had none (the stand-in and replay targets send nothing outside this machine). */
  scope: { spec: string; contract: Digest; target: string; policy?: SafetyPolicy; subjects: RunManifest["subjects"] };
  requests: { sent: number; refused: number; byMethod: Record<string, number>; firstAt: string; lastAt: string };
  /** Findings grouped by the blamed artifact, each with its evidence excerpts, its repro and the precision cell when one exists. */
  byBlame: Array<{ blame: Blame; subject: string; findings: AccessReportFinding[] }>;
  notProven: Array<{ operation: string; subject: SubjectId; reason: string }>;
  coverage: CoverageSummary;
  cleanup?: TeardownReport;
  /** Added to DESIGN 3.9: the verdict's own lines, so the report can be read without the JSON. */
  result: Verdict["result"];
  gating: string[];
  quarantined: number;
  baselined: number;
  notes: string[];
  /** Verdict.cross, when the run compared published packages. */
  cross?: CrossTable;
}

/** Added to DESIGN 3.9. Everything `buildAccessReport` cannot read from the verdict or the run directory. */
export interface AccessReportOptions {
  /** The spec as the user named it. Default: the contract digest. */
  spec?: string;
  title?: string;
  /** ISO time. Default: the run's own start time, so the same run gives the same report. */
  generatedAt?: string;
  /** Default: the table shipped with this build (`loadPrecision()`). */
  precision?: PrecisionTable;
  /** Exported tests per finding fingerprint (export.ts). */
  exported?: Readonly<Record<string, ExportedTest[]>>;
}
