/**
 * Judges: pure functions over recorded exchanges. Types only.
 *
 * DESIGN section 1 says `judge` imports `contract`, `cases/types`, `subjects/types` and the
 * kernel. Its own JudgeContext also names the target and the evidence record, which live in
 * `targets/types`; that import is type-only and points down the import direction.
 */
import type { Blame, Confidence, Finding, FindingCode, Severity, Tool } from "../findings/types.js";
import type { JsonPointer } from "../source/pointers.js";
import type { Contract } from "../contract/types.js";
import type { BuiltMap, WireCase } from "../cases/types.js";
import type { Target, TargetSpec } from "../targets/types.js";
import type { NotProvable, SubjectCall, SubjectSpec } from "../subjects/types.js";

export type JudgeStage = "route" | "security" | "headers" | "query" | "body" | "status" | "content-type" | "response-body" | "attempts" | "decode" | "flow";

export type StageState = "pass" | "fail" | "skipped" | "not-applicable";

export type ControlResult =
  | { kind: "accepted"; status: number }
  /** The contract-valid raw request was refused. */
  | { kind: "rejected"; status: number; excerpt: string }
  | { kind: "not-sent"; reason: NotProvable };

export interface JudgeContext {
  contract: Contract;
  /** "check", "audit" or "trust". */
  tool: Tool;
  subject: SubjectSpec;
  call: SubjectCall;
  /** The case, when the call came from one. A flow step has none. */
  case?: WireCase;
  built: BuiltMap;
  target: Pick<Target, "deterministic" | "responseBlame"> & { kind: TargetSpec["kind"] };
  control?: ControlResult;
  /** Removes secrets from excerpts (CredentialStore.redact). */
  redact(text: string): string;
}

export interface IssueLocation {
  in: "route" | "path" | "query" | "header" | "cookie" | "body" | "status" | "content-type" | "result" | "attempts";
  name?: string;
  pointer?: string;
}

/** One problem before blame is decided. */
export interface RawIssue {
  code: FindingCode;
  kind: string;
  stage: JudgeStage;
  side: "request" | "response" | "result";
  operationKey: string;
  at: IssueLocation;
  schemaPointer?: JsonPointer;
  keyword?: string;
  /** Short, redacted, never equal to observed. */
  expected?: string;
  observed?: string;
  /** Exchange.seq */
  exchange?: number;
}

export interface JudgedCall {
  findings: Finding[];
  stages: Record<JudgeStage, StageState>;
  /** A 2xx answer was received, every applicable stage passed and the returned value was judged. */
  proven: boolean;
  errorPathOnly: boolean;
}

/* -------------------------------------------------------------- attempts */

export interface Attempt {
  n: number;
  seq: number;
  atMs: number;
  method: string;
  path: string;
  status?: number;
  fault?: string;
  idempotencyKey?: string;
  bodySha256: string;
}

export interface AttemptReport {
  operationKey: string;
  attempts: Attempt[];
  unsafe: boolean;
  /** Seconds the last Retry-After asked for, and the gap that followed. */
  retryAfter?: { askedS: number; waitedMs: number };
}

/* ----------------------------------------------------------------- blame */

export interface Attribution {
  blame: Blame;
  confidence: Confidence;
  severity: Severity;
  gating: boolean;
  why: string;
}

/* ----------------------------------------------------------------- codes */

export interface CodeInfo {
  code: FindingCode;
  /** Finding.kind, stable, in the fingerprint. */
  kind: string;
  title: string;
  /** What it means, how to confirm it by hand, the usual causes. */
  explain: string;
  /** Default. */
  severity: Severity;
  tier: "gating" | "advisory";
  /** One sentence per blamed party. */
  fix: string;
}
