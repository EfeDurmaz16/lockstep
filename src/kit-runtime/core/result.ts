/**
 * What one invocation of the kit runtime returns to a front (design-pr7 4.4): a value with its metadata, or a
 * failure with a reason from one taxonomy, the steps a caller can take next, and whether anything was sent.
 *
 * Types only. Runs inside the customer's process: no import from the rest of src.
 */
import type { OpKey } from "./row.js";
import type { SdkCallInput } from "./sdk-bridge.js";

export type FailureReason =
  | "usage" | "validation" | "context_missing" | "confirmation_required" | "approval_required" | "approval_declined"
  | "auth_missing" | "auth_rejected" | "forbidden" | "not_found" | "conflict" | "rate_limited" | "api_error"
  | "timeout" | "network" | "outcome_unknown" | "interrupted" | "unsupported" | "config_invalid" | "internal";
export interface FieldError { path: string; message: string; code?: string }
/** A step the caller can take. `op` and `args` are rendered per surface (a command line, a tool call) and are checked runnable. */
export interface NextStep { op?: OpKey; args?: Partial<SdkCallInput>; text?: string }
export interface Failure {
  reason: FailureReason;
  /** One sentence, already through untrusted(). */
  message: string;
  status?: number;
  code?: string;
  requestId?: string;
  retryable: boolean;
  fields?: FieldError[];
  next: NextStep[];
  /** Whether a request may have reached the API. "none" is a promise: nothing was sent. */
  sent: "none" | "maybe" | "yes";
  idempotencyKey?: string;
  detail?: Record<string, unknown>;
}
export interface Warning {
  kind: "deprecated-operation" | "deprecation-header" | "sunset-header" | "alias" | "rate-limited" | "truncated" | "production-target" | "drift" | "unknown-fields";
  message: string;
}
/** Never a value. */
/** `page`: the envelope of a list page the rows of a collected list came from (instancePath is into that page). */
export interface DriftNote { where: "response" | "page"; instancePath: string; schemaPath: string; expected: string; got: string }
/** Secrets already redacted. */
export interface PlannedRequest { method: string; url: string; headers: Record<string, string>; body?: unknown }
export interface ResultMeta {
  status?: number;
  requestId?: string;
  attempts: number;
  waitedMs: number;
  /**
   * A collected list: `next` is this kit's token (`--next`). One page (an MCP call, `--raw`): `next` is the API's own
   * value for the input `input` names (a cursor, a page number, an offset), null on the last page.
   */
  page?: { next: string | number | null; fetched: number; complete: boolean; input?: string };
  warnings: Warning[];
  drift?: DriftNote[];
  planned?: PlannedRequest;
  idempotencyKey?: string;
}
export type CommandResult<T = unknown> = { ok: true; data: T; meta: ResultMeta } | { ok: false; failure: Failure; meta: ResultMeta };
