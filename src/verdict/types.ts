/**
 * The verdict: what a run proved per operation and subject, which findings fail it, and the
 * report built from it. Types only.
 */
import type { Blame, Finding, Tool } from "../findings/types.js";
import type { PrecisionCell } from "../findings/precision.js";
import type { Baseline } from "../suppress/baseline.js";
import type { Digest } from "../source/document.js";
import type { SafetyPolicy, TeardownReport } from "../targets/types.js";
import type { NotProvable, SubjectCall, SubjectId, SubjectResult } from "../subjects/types.js";
import type { JudgedCall, JudgeStage, StageState } from "../judge/types.js";
import type { BudgetReport, CheckPlan, RunManifest } from "../engine/types.js";
import type { SelfTestReport } from "../selftest/types.js";

export type CellState = "proven" | "failed" | "error-path-only" | "not-implemented" | "not-provable" | "not-run";

export interface CoverageCell {
  operationKey: string;
  subject: SubjectId;
  state: CellState;
  cases: number;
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
  subjects: Array<{ subject: SubjectId; status: CellState; judged: boolean; cases: number; reason?: string }>;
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
}

/** What `buildVerdict` takes. */
export interface VerdictInput {
  plan: CheckPlan;
  findings: Finding[];
  coverage: Coverage;
  manifest: RunManifest;
  baseline: Baseline;
  today: string;
  selfTest?: SelfTestReport;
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
  scope: { spec: string; contract: Digest; target: string; policy: SafetyPolicy; subjects: RunManifest["subjects"] };
  requests: { sent: number; refused: number; byMethod: Record<string, number>; firstAt: string; lastAt: string };
  /** Findings grouped by the blamed artifact, each with its evidence excerpts, its repro and the precision cell when one exists. */
  byBlame: Array<{ blame: Blame; subject: string; findings: AccessReportFinding[] }>;
  notProven: Array<{ operation: string; subject: SubjectId; reason: string }>;
  coverage: CoverageSummary;
  cleanup?: TeardownReport;
}
