/**
 * The engine: what a check run is asked, what it plans before a request is sent, and what it
 * writes to the run directory. Types only.
 */
import type { Tool } from "../findings/types.js";
import type { Digest } from "../source/document.js";
import type { Contract } from "../contract/types.js";
import type { CaseFile } from "../cases/types.js";
import type { SafetyPolicy, TargetSpec } from "../targets/types.js";
import type { PublishedRef, SubjectId, SubjectSpec } from "../subjects/types.js";
import type { FlowPlan } from "../flows/types.js";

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
}

/** What `planCheck` returns when nothing can be judged (exit 2). */
export interface CannotJudge {
  cannotJudge: string;
}
