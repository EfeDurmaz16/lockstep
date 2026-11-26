/**
 * Targets: what answers the requests (the stand-in, a live URL, or a recording), the one
 * admission policy in front of a live target, the recording proxy and the ledger of what a
 * run created. Types only. `targets` never imports `subjects`.
 */
import type { Exchange, WireRequest } from "../wirekit/exchange.js";
import type { Fault, Respond, Script } from "../wirekit/script.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { Contract, WirePlacement } from "../contract/types.js";
import type { FaultPlan } from "../cases/types.js";

export type { FaultPlan } from "../cases/types.js";

/**
 * "ts", "python", "python-async", "go", "cli", "mcp", "docs", "control", or "npm:<name>" and
 * "pypi:<name>" for published packages.
 * Declared here, not in src/subjects, because the proxy and the ledger name the subject and
 * `targets` sits below `subjects`; src/subjects/types.ts re-exports it under the same name.
 */
export type SubjectId = string;

/** A credential by name only. The value lives in the PR 2 CredentialStore. */
export interface CredentialRef {
  scheme: string;
  env: string;
}

export interface SafetyPolicy {
  mode: "read-only" | "sandbox-writes";
  /** Hosts that may receive a non-read request. Ignored in read-only. Empty means none. */
  hostAllow: readonly string[];
  /** OperationKeys admitted although the method or the side-effect list says no. */
  allowOps: readonly string[];
  /** OperationKeys never sent. */
  denyOps: readonly string[];
  deletes: "never" | "own-resources";
  budget: { maxRequests: number; maxRps: number; maxWallMs: number };
  /** Sent as x-lockstep-run and appended to the user agent when tagRequests is true. */
  runTag: string;
  tagRequests: boolean;
  /** false: the run directory stores shapes and salted hashes of bodies, not values. */
  keepValues: boolean;
}

export type Refusal = "read-only" | "host-not-allowed" | "denied-operation" | "side-effect-get" | "budget" | "rate" | "not-own-resource" | "unrouted";

export type Admission = { allow: true } | { allow: false; reason: Refusal; detail: string };

export interface BudgetState {
  sent: number;
  startedMs: number;
  lastSentMs: number;
}

/** What `admit` reads of one request. */
export interface AdmitRequest {
  method: string;
  path: string;
  host: string;
}

export type TargetSpec =
  | { kind: "stand-in"; faults?: FaultPlan }
  | { kind: "live"; baseUrl: string; policy: SafetyPolicy; credentials: readonly CredentialRef[] }
  | { kind: "replay"; from: string; strict: boolean };

/**
 * What the proxy tells a target about one request.
 * DESIGN 2.1 put this in the kernel (src/wirekit/responder.ts) and had the recording server fill
 * it. The kernel responder as built receives the request only, so the type lives here and the
 * proxy fills it from its own bookkeeping: it opens the window, so it knows `window`, and it
 * counts requests per window by method and path for `attempt`. `seq` is the proxy's own arrival
 * count for the session; it is matched to `Exchange.seq` after the window closes, never assumed
 * equal inside the responder.
 */
export interface ResponderInfo {
  seq: number;
  /** The open callId. */
  window?: string;
  /** 0 for the first request with this method and path in this window, then 1, 2, ... */
  attempt: number;
}

export interface TargetHealth {
  ok: boolean;
  detail: string;
}

export interface Target {
  readonly spec: TargetSpec;
  /** true: the same request gets the same answer (stand-in, replay). */
  readonly deterministic: boolean;
  readonly writable: boolean;
  /** Who is blamed when a response breaks the contract. */
  readonly responseBlame: "api" | "standin";
  /**
   * Answers one admitted request. Never throws.
   * A kernel responder cannot return a fault, so the proxy turns `{ fault }` into a script step
   * for the window (a step wins over the responder); a FaultPlan known before the call is loaded
   * as script steps up front.
   */
  respond(request: WireRequest, info: ResponderInfo & { subject: SubjectId }): Promise<Respond | { fault: Fault }>;
  health(): Promise<TargetHealth>;
  close(): Promise<void>;
}

export interface StandInOptions {
  faults?: FaultPlan;
  seed?: number;
  /** Rows per page when the request sends no limit. Default 20. */
  pageSize?: number;
}

export interface StandInFailure {
  operationKey: string;
  status: number;
  /** The failing keyword, or "generate" when no value passes the response schema at all. */
  keyword: string;
  schemaPointer: string;
  instancePath: string;
  message: string;
}

export interface StandInStats {
  answers: number;
  /** Answers that failed their own response schema (gate G5-11). */
  invalid: number;
  /** Answers with a status the operation does not declare (a 400 or 404 the spec leaves out). Not counted as invalid. */
  undeclaredStatus: number;
  /** Valid answers that could not show every field of the stored record. */
  partial: number;
  /** Requests that matched no operation. */
  unrouted: number;
  /** Requests answered with a 4xx because they broke the contract. */
  rejected: number;
}

/** What the engine reads off the stand-in besides the Target members. */
export interface StandInTarget extends Target {
  /** Counts since start: answers, answers that failed their own schema (gate G5-11), and the rest. */
  stats(): StandInStats;
  /** One entry per answer that failed its own response schema, in the order they were sent. */
  failures(): StandInFailure[];
  /**
   * The target's fault plan as a script to load for one call (`session.begin(callId, script)`):
   * for one operation when a key is given, else for every request. Undefined with no plan.
   */
  faultScript(operationKey?: string): Script | undefined;
}


/* ----------------------------------------------------------------- proxy */

/**
 * One recorded exchange with what the run knows about it.
 * Declared here, not in src/engine, because the proxy session returns it and `targets` sits
 * below `engine`; src/engine/types.ts re-exports it under the same name.
 */
export interface EvidenceRecord {
  exchange: Exchange;
  subject: SubjectId;
  callId: string;
  caseId?: string;
  flow?: { id: string; step: number };
  /**
   * true: the request was handed to the target, or a script step of the call answered it.
   * false: the proxy answered in the target's place with a 599 and nothing was sent: `refusal`
   * when the policy said no, otherwise the reason is in the x-lockstep-refused header of the
   * recorded response (credential, streaming-live, ledger).
   * A target may still answer an admitted request with a 599 of its own (network, replay-miss):
   * read `refusedReason(exchange)` in policy.ts before judging any response.
   */
  admitted: boolean;
  refusal?: Refusal;
  /** What was sent upstream when it differs from what the subject sent (placeholder swapped, tags added). Names only. */
  rewritten?: string[];
  /**
   * Added to DESIGN 3.4. Where the subject put a credential placeholder that the contract does not
   * name: "body", "path", "header:x-token", "query:key", "cookie:sid". The request went upstream
   * with the placeholder still there. The judge raises LS-REQ-AUTH-PLACEMENT from it. Names only.
   */
  unplaced?: string[];
}

/** Added to DESIGN 3.4. What the engine knows about a call when it opens it; copied onto every record of the call. */
export interface CallTag {
  caseId?: string;
  flow?: { id: string; step: number };
}

export interface ProxyRefusal {
  callId: string;
  request: Pick<WireRequest, "method" | "path">;
  admission: Extract<Admission, { allow: false }>;
}

export interface ProxySession {
  /** The base URL the subject is pointed at: the recording server, plus the contract's first base path. */
  readonly baseUrl: string;
  readonly subject: SubjectId;
  /** Opens a wirekit window. A script (a case's respond, a fault plan) wins over the target for this call. */
  begin(callId: string, script?: Script, tag?: CallTag): void;
  end(): Promise<EvidenceRecord[]>;
  refusals(): ProxyRefusal[];
  close(): Promise<void>;
}

/** Placeholder token to credential name. The subject is configured with the placeholder; the proxy swaps it on the way out. */
export type PlaceholderMap = ReadonlyMap<string, { credential: string; placements: readonly WirePlacement[] }>;

/**
 * What `startProxy` takes. One session per subject, each on its own RecordingServer, all sharing
 * one Target, one Ledger and one BudgetState.
 * DESIGN 3.4 passed a running `server: RecordingServer` here. The kernel takes its responder as
 * a start option only (`startRecordingServer({ responder })`), so there is no `server` member:
 * `startProxy` is async and starts its own RecordingServer with the session's responder.
 */
export interface ProxyDeps {
  target: Target;
  contract: Contract;
  subject: SubjectId;
  policy?: SafetyPolicy;
  ledger: Ledger;
  budget: BudgetState;
  /** The upstream request goes through `runtime.http` (PolicyFetch); credentials through `runtime.creds`. */
  runtime: RuntimeContext;
  placeholder?: PlaceholderMap;
}

/* ---------------------------------------------------------------- ledger */

export interface LedgerEntry {
  subject: SubjectId;
  /** The flow id of the call that created it (CallTag.flow.id), else the callId. */
  flow: string;
  /** OperationKey */
  created: string;
  resource: string;
  id: string;
  /** How to remove it, when the contract has a delete for the resource. */
  remove?: { operationKey: string; path: Record<string, string> };
  /**
   * The arrival number of the creating request in its subject's proxy session. Creation order
   * across subjects is the order of the lines in ledger.ndjson, not this number.
   */
  createdSeq: number;
  removed?: { status: number; seq: number };
}

export interface Ledger {
  /**
   * Appended to <run dir>/ledger.ndjson and flushed before the next request. One entry per
   * (subject, resource, id): recording the same key again while it is pending changes nothing.
   */
  record(entry: LedgerEntry): void;
  /** True when the concrete path addresses a resource this run created. */
  owns(method: string, path: string): boolean;
  /** Not yet removed, in creation order. */
  pending(): LedgerEntry[];
  markRemoved(entry: LedgerEntry, status: number, seq: number): void;
}

export interface TeardownReport {
  removed: number;
  failed: Array<{ entry: LedgerEntry; status?: number; detail: string }>;
  skipped: number;
}

/** How teardown sends one removal: through the control sender and the same admission function. */
export type TeardownSend = (operationKey: string, path: Record<string, string>) => Promise<Exchange | undefined>;
