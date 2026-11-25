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
  | { kind: "rejected"; status: number; excerpt: string; /** Added to DESIGN 3.7: the rejection came back with a second seed (DESIGN 4.6: then the API is blamed). */ repeated?: boolean }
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
  /**
   * Added to DESIGN 3.7. The call was sent without a credential on purpose (DESIGN 4.4, stage 2):
   * the security stage is skipped.
   */
  withoutCredential?: boolean;
  /** Removes secrets from excerpts (CredentialStore.redact). */
  redact(text: string): string;
}

export interface IssueLocation {
  in: "route" | "path" | "query" | "header" | "cookie" | "body" | "status" | "content-type" | "result" | "attempts";
  /** The parameter, header or query key; for `required` and `additionalProperties` the property name. */
  name?: string;
  /**
   * A pointer into the call's CaseInput, in the form BuiltMap uses: "/body/amount", "/query/limit",
   * "/path/id", "/headers/x-tenant". Blame reads it against `built.invented` and `built.fromExample`.
   * On a response-side issue it is the RFC 6901 path into the response body ("/items/0/total").
   */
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
  /**
   * Added to DESIGN 3.7, for blame (4.6 row 1). true: the value on the wire at `at.pointer` is the
   * value the call's input holds there, so the subject passed it on unchanged. false: the subject
   * changed, dropped, added or built it. Absent when the issue has no input value to compare with.
   */
  wireEqualsInput?: boolean;
  /** Added to DESIGN 3.7, for blame: the status of the exchange's response, when it has one. */
  responseStatus?: number;
  /**
   * Added to DESIGN 3.7. Set by the decode judge on an issue found while keys were matched after
   * lower-casing and removing "_" and "-" (DESIGN 4.5), or, with "unknown", on an issue that read
   * the returned value by the wire's keys although the subject's map is unknown. Blame holds such
   * an issue at medium.
   */
  responseMap?: "key-normalized" | "unknown";
  /** Added to DESIGN 3.7: one short clause for the claim when there is no expected and observed pair. Redacted by toFinding. */
  detail?: string;
}

/** Added to DESIGN 3.7: what the eight stages said about one exchange, before blame. `judge` is `judgeExchange` plus blame. */
export interface ExchangeJudgement {
  /** The operation the request was judged as. Absent when the route stage stopped or the exchange was not judged. */
  operationKey?: string;
  /** false: a refusal by the proxy (599 with x-lockstep-refused). Nothing was judged. */
  judged: boolean;
  issues: RawIssue[];
  stages: Record<JudgeStage, StageState>;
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
