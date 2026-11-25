/**
 * The engine: what a check run is asked, what it plans before a request is sent, and what it
 * writes to the run directory. Types only.
 */
import type { Tool } from "../findings/types.js";
import type { Digest } from "../source/document.js";
import type { Contract, ContractOptions } from "../contract/types.js";
import type { LoadOptions } from "../source/load.js";
import type { LowerOptions } from "../graph/lower.js";
import type { CaseFile } from "../cases/types.js";
import type { SafetyPolicy, TargetSpec } from "../targets/types.js";
import type { KitSubject, PublishedRef, SubjectDeps, SubjectId, SubjectSpec } from "../subjects/types.js";
import type { Expectation, FlowPlan } from "../flows/types.js";
import type { Finding } from "../findings/types.js";
import type { Baseline } from "../suppress/baseline.js";
import type { BuiltMap } from "../cases/types.js";
import type { Outcome } from "../wirekit/protocol.js";
import type { NotProvable, SubjectCall } from "../subjects/types.js";
import type { ControlResult } from "../judge/types.js";
import type { Target } from "../targets/types.js";

export type { EvidenceRecord } from "../targets/types.js";

export interface RunManifest {
  schema: "lockstep.run/v1";
  runId: string;
  lockstep: string;
  startedAt: string;
  seed: number;
  contract: Digest;
  subjects: Array<Pick<SubjectSpec, "id" | "source" | "findingSubject" | "version" | "latest">>;
  target: { kind: TargetSpec["kind"]; host?: string; policy?: SafetyPolicy };
  requests: { sent: number; refused: number; byMethod: Record<string, number> };
  /** File name to sha256. */
  files: Record<string, string>;
  /**
   * Added to DESIGN 3.8. What the static step did, so a run that could not typecheck is not read
   * as one that typechecked clean. "skipped": node's ambient types did not resolve in this install.
   */
  checks?: { typecheck: "clean" | "errors" | "skipped" | "not-applicable" };
  /**
   * Added to DESIGN 3.8. What the judges read besides the exchanges and outcomes, so a run can be
   * judged again from its directory alone (`rejudge`).
   */
  judge?: JudgeFacts;
}

/** Added to DESIGN 3.8. Everything `rejudge` needs that is not an exchange, an outcome or a case. */
export interface JudgeFacts {
  tool: Tool;
  /** The subjects that ran, with their capabilities. The control is always here. */
  subjects: SubjectSpec[];
  /** The subjects an operation must be proven on (the control only when it is the only subject). */
  counted: SubjectId[];
  /** How the judges read the target. A replay of a recorded run carries the recorded target's facts. */
  target: Pick<Target, "deterministic" | "responseBlame"> & { kind: TargetSpec["kind"] };
  unplanned: FlowPlan["unplanned"];
  today: string;
  baseline: Baseline;
  tiers?: Record<string, "gating" | "advisory">;
  cannotJudge?: string;
  /** false: bodies were stored as shapes and hashes, so the directory cannot be judged again. */
  valuesKept: boolean;
}

/** Added to DESIGN 3.8. One line of outcomes.ndjson. */
export type OutcomeRow = CallRow | StaticRow;

/** One call of one subject: what was asked and what came back. Its exchanges are in exchanges.ndjson under the same subject and callId. */
export interface CallRow {
  kind: "call";
  subject: SubjectId;
  callId: string;
  phase: "case" | "flow" | "fault" | "teardown";
  call: Omit<SubjectCall, "script">;
  caseId?: string;
  flow?: { id: string; step: number };
  /** What the flow step expects of its answer (an authored status, gone after delete): judged from the row. */
  expect?: Expectation[];
  built: BuiltMap;
  result: { kind: "ran"; outcome: Outcome; ms: number } | { kind: "not-provable"; reason: NotProvable; detail: string };
  /** What the control got for the same call, on a target that is not deterministic. */
  control?: ControlResult;
  withoutCredential?: boolean;
}

/** Findings that come from no call: the kit does not typecheck or load, its types miss a declared field. */
export interface StaticRow {
  kind: "static";
  findings: Finding[];
}

export interface BudgetReport {
  pairsJudged: number;
  quarantined: number;
  ambiguous: number;
  ambiguousShare: number;
  perThousandQuarantined: number;
  degraded: boolean;
}

export interface BaselineUpdate {
  reason: string;
  ticket?: string;
  expires?: string;
}

export interface CheckOptions {
  spec?: string;
  cwd: string;
  kit?: string;
  /** Added to DESIGN 3.8: the project's generate.out. A kit there is the one judged when --kit is absent and the working directory holds none. */
  kitOut?: string;
  gen?: boolean;
  subjects?: readonly SubjectId[];
  published?: readonly PublishedRef[];
  baseUrl?: string;
  allowWrites?: readonly string[];
  replay?: string;
  record?: string;
  scenarios?: string;
  cases?: string;
  writeCases?: boolean;
  seed?: number;
  limit?: number;
  maxRequests?: number;
  rps?: number;
  /** Added to DESIGN 3.8: how the spec is loaded (the project's overlay, prefetched remote documents, text already read). */
  load?: LoadOptions & LowerOptions & ContractOptions;
  /** Added to DESIGN 3.8: the emulator fixture the live target is (`--emulate`). It takes no credential. */
  emulate?: string;
  /** Added to DESIGN 3.8: `--no-tag` (decision D7). */
  noTag?: boolean;
  /** Added to DESIGN 3.8: the credential's name in the runtime's store, for a live target. */
  credential?: string;
  baseline?: string;
  updateBaseline?: BaselineUpdate;
  selfTest?: boolean;
  evolve?: boolean;
  planOnly?: boolean;
  teardown?: string;
  maxOmitted?: string;
  report?: string;
  json?: boolean;
  keepValues?: boolean;
  trustSubjects?: boolean;
  /** Default "check". */
  tool?: Tool;
  /** Added to DESIGN 3.8: codes whose tier this run changes (`--evolve=gate` makes LS-DEC-FORWARD-COMPAT fail the run). Stored in run.json, so `rejudge` reads the same rule. */
  tiers?: Record<string, "gating" | "advisory">;
  /** Added to DESIGN 3.8: false sends no planted fault call (`lockstep replay` sends one case and nothing else). */
  faults?: false;
  /** Added to DESIGN 3.8: subjects that are not kit surfaces (audit's and trust's configured clients). */
  extra?: ExtraSubjects;
}

/**
 * Added to DESIGN 3.8. Subjects the caller brings: the engine gives each id its own proxy session
 * on the run's target, ledger and budget, starts them through `start`, and runs every case, flow
 * and planted fault through them as it does for a kit surface.
 *
 * One that does not load is not a finding against it (the fault may be the caller's own setup):
 * it is named in a note and is not a subject an operation must be proven on. When none of the
 * subjects asked for loads, the run cannot judge.
 */
export interface ExtraSubjects {
  ids: readonly SubjectId[];
  start(deps: (id: SubjectId) => SubjectDeps): Promise<KitSubject[]>;
}

export interface CheckPlan {
  contract: Contract;
  subjects: SubjectSpec[];
  target: TargetSpec;
  cases: CaseFile;
  flows: FlowPlan;
  seed: number;
  runDir: string;
  requestsPlanned: { read: number; write: number };
  /** Added to DESIGN 3.8. The kit the subjects are loaded from; absent when only the control runs. */
  kit?: { dir: string; source: "generated" | "committed" };
  /** The kit's README examples run as the docs subject (--subject docs). Not one of the subjects an operation must be proven on. */
  docs?: boolean;
  /** Added to DESIGN 3.8. The subject ids asked for, the control excluded. */
  subjectIds?: readonly SubjectId[];
  /** Added to DESIGN 3.8. The run's id; a live policy's run tag is built from it. */
  runId?: string;
  /** Added to DESIGN 3.8. Lines for the person: scenario problems, what was left out and why. */
  notes?: string[];
  /** Added to DESIGN 3.8. Copied from CheckOptions.extra. */
  extra?: ExtraSubjects;
}

/** What `planCheck` returns when nothing can be judged (exit 2). */
export interface CannotJudge {
  cannotJudge: string;
}
