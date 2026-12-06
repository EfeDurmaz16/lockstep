/**
 * One failure taxonomy for both fronts (design-pr7 4.5): the status map, a bridge failure turned into a Failure,
 * and the next steps a caller can take, built only from the row's links. A step whose required inputs cannot be
 * filled from what the caller sent is dropped, never guessed.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import type { ResolvedTarget } from "./credentials.js";
import type { Failure, FailureReason, FieldError, NextStep } from "./result.js";
import type { IdentityRow, InputRow, OperationRow, OpKey, PathRow, TableSource } from "./row.js";
import { redact, untrusted, urlSecrets } from "./sanitize.js";
import type { SdkCallInput, SdkFailure } from "./sdk-bridge.js";
import { isPlainObject } from "./shapes.js";

/** The one status map. A status not listed is api_error. */
export const STATUS_REASON: Readonly<Record<number, FailureReason>> = Object.freeze({
  400: "api_error",
  401: "auth_rejected",
  403: "forbidden",
  404: "not_found",
  405: "api_error",
  406: "api_error",
  408: "timeout",
  409: "conflict",
  410: "not_found",
  412: "conflict",
  413: "api_error",
  415: "api_error",
  422: "api_error",
  423: "conflict",
  429: "rate_limited",
  500: "api_error",
  502: "api_error",
  503: "api_error",
  504: "timeout",
});

export function reasonForStatus(status: number): FailureReason {
  return STATUS_REASON[status] ?? "api_error";
}

/** The longest a Failure message may be. */
export const FAILURE_MESSAGE_CHARS = 500;

export interface FailureInit {
  status?: number;
  code?: string;
  requestId?: string;
  retryable?: boolean;
  fields?: FieldError[];
  next?: NextStep[];
  sent?: Failure["sent"];
  idempotencyKey?: string;
  detail?: Record<string, unknown>;
}

/** A Failure with its message made one safe line. Defaults: not retryable, no next steps, nothing sent. */
export function makeFailure(reason: FailureReason, message: string, init: FailureInit = {}): Failure {
  return {
    reason,
    message: untrusted(message, "model", { maxChars: FAILURE_MESSAGE_CHARS }),
    ...(init.status !== undefined ? { status: init.status } : {}),
    ...(init.code !== undefined ? { code: untrusted(init.code, "model", { maxChars: 120 }) } : {}),
    ...(init.requestId !== undefined ? { requestId: untrusted(init.requestId, "model", { maxChars: 200 }) } : {}),
    retryable: init.retryable ?? false,
    ...(init.fields?.length ? { fields: init.fields } : {}),
    next: init.next ?? [],
    sent: init.sent ?? "none",
    ...(init.idempotencyKey !== undefined ? { idempotencyKey: init.idempotencyKey } : {}),
    ...(init.detail ? { detail: init.detail } : {}),
  };
}

/** A Failure carried by a throw, for the few functions whose signature throws (resolveTarget). */
export class FailureError extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure.message);
    this.name = "FailureError";
    this.failure = failure;
  }
}

/** Whether a call may change state: anything not classed read. */
export function isUnsafe(row: Pick<OperationRow, "safety">): boolean {
  return row.safety.class !== "read";
}

/** Every credential value the target holds, for redaction: the credential, the extra ones, and any the base URL carries. */
export function targetSecrets(target: Pick<ResolvedTarget, "credential" | "extra"> & { baseUrl?: string } | undefined): string[] {
  if (!target) return [];
  return [...(target.credential ? [target.credential.value] : []), ...Object.values(target.extra), ...(target.baseUrl !== undefined ? urlSecrets(target.baseUrl) : [])];
}

function valueAt(value: unknown, path: PathRow): unknown {
  let at = value;
  for (const key of path) {
    if (Array.isArray(at) && typeof key === "number") at = at[key];
    else if (isPlainObject(at)) at = at[String(key)];
    else return undefined;
  }
  return at;
}

/** Field errors the API's own error body names, through the row's declared error paths, else its common shapes. */
function apiFields(row: OperationRow, status: number | undefined, body: unknown, secrets: readonly string[]): FieldError[] {
  if (status === undefined || body === undefined) return [];
  const entry = row.errors.find((error) => error.status === status) ?? row.errors.find((error) => error.status === `${String(status)[0]}XX` || error.status === "default");
  const param = entry?.param ? valueAt(body, entry.param) : undefined;
  const message = entry?.message ? valueAt(body, entry.message) : undefined;
  const code = entry?.code ? valueAt(body, entry.code) : undefined;
  const found = typeof param === "string" && param ? [{ path: param, message, code }] : commonFields(body);
  return found.map((field) => ({
    path: untrusted(redact(field.path, secrets), "model", { maxChars: 200 }),
    message: untrusted(redact(typeof field.message === "string" ? field.message : "the API refused this value", secrets), "model", { maxChars: 300 }),
    ...(typeof field.code === "string" ? { code: untrusted(field.code, "model", { maxChars: 120 }) } : {}),
  }));
}

/**
 * Field errors in the shapes many APIs share, for a body whose row declares no field path: a list under `errors`
 * (GitHub's 422, many problem+json bodies), `invalid-params` (RFC 9457) or `invalidFields`, each item naming its field
 * as `field`, `name` or `param`; else a string `param` (Stripe). At most five, at the top or under `error`.
 */
function commonFields(body: unknown): Array<{ path: string; message?: unknown; code?: unknown }> {
  const out: Array<{ path: string; message?: unknown; code?: unknown }> = [];
  for (const node of [body, isPlainObject(body) ? body.error : undefined]) {
    if (!isPlainObject(node)) continue;
    for (const key of ["errors", "invalid-params", "invalid_params", "invalidFields"]) {
      const list = node[key];
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!isPlainObject(item)) continue;
        const path = [item.field, item.name, item.param].find((candidate) => typeof candidate === "string" && candidate !== "");
        if (typeof path === "string") out.push({ path, message: item.message ?? item.detail ?? item.reason, code: item.code });
      }
    }
    if (!out.length && typeof node.param === "string" && node.param) out.push({ path: node.param, message: node.message, code: node.code });
    if (out.length) break;
  }
  return out.slice(0, 5);
}

export interface FailureContext { identity: IdentityRow; target: ResolvedTarget; input: SdkCallInput; idempotencyKey?: string }

/** A bridge failure in the one taxonomy. `next` is left empty: nextSteps() fills it, since it reads the table. */
export function failureFor(row: OperationRow, sdk: SdkFailure, ctx: FailureContext): Failure {
  const secrets = targetSecrets(ctx.target);
  let reason: FailureReason;
  switch (sdk.kind) {
    case "api":
      reason = sdk.status !== undefined ? reasonForStatus(sdk.status) : "api_error";
      break;
    case "network":
      reason = "network";
      break;
    case "timeout":
      reason = "timeout";
      break;
    case "aborted":
      reason = "interrupted";
      break;
    case "config":
      reason = sdk.code === "missing-credential" ? "auth_missing" : sdk.code === "validation" ? "validation" : "config_invalid";
      break;
  }
  const detail: Record<string, unknown> = { attempts: sdk.attempts, kind: sdk.kind };
  const retryAfter = sdk.headers ? retryAfterOf(sdk.headers) : undefined;
  if (retryAfter !== undefined) detail.retryAfterMs = retryAfter;
  let message = redact(sdk.message, secrets);
  let retryable = sdk.retryable;
  // A state-changing call that may have reached the API and got no answer: say so, never "failed".
  if (isUnsafe(row) && sdk.sent !== "none" && sdk.status === undefined && reason !== "validation" && reason !== "auth_missing" && reason !== "config_invalid") {
    reason = "outcome_unknown";
    message = `${row.method.toUpperCase()} ${row.path} may have been applied: ${sdk.kind === "timeout" ? "the time ran out" : sdk.kind === "aborted" ? "it was stopped" : "the connection ended"} before an answer came back (${message}). Check before sending it again.`
      + (ctx.idempotencyKey ? " Sending it again with the same idempotency key is safe." : "");
    retryable = ctx.idempotencyKey !== undefined;
  }
  return makeFailure(reason, message, {
    ...(sdk.status !== undefined ? { status: sdk.status } : {}),
    ...(sdk.code !== undefined && sdk.kind === "api" ? { code: sdk.code } : {}),
    ...(sdk.requestId !== undefined ? { requestId: sdk.requestId } : {}),
    retryable,
    fields: apiFields(row, sdk.status, sdk.body, secrets),
    sent: sdk.sent,
    ...(ctx.idempotencyKey !== undefined ? { idempotencyKey: ctx.idempotencyKey } : {}),
    detail,
  });
}

/** Milliseconds a Retry-After or retry-after-ms header asks for, when it is a plain number. */
export function retryAfterOf(headers: Record<string, string>): number | undefined {
  const get = (name: string): string | undefined => {
    for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === name) return value;
    return undefined;
  };
  const ms = get("retry-after-ms")?.trim();
  if (ms && /^\d+(\.\d+)?$/.test(ms)) return Number(ms);
  const seconds = get("retry-after")?.trim();
  if (seconds && /^\d+(\.\d+)?$/.test(seconds)) return Number(seconds) * 1000;
  return undefined;
}

/* ------------------------------------------------------------------------
 * Next steps
 * --------------------------------------------------------------------- */

type Location = "path" | "query" | "headers" | "cookies";
const LOCATION: Readonly<Record<Exclude<InputRow["in"], "body">, Location>> = { path: "path", query: "query", header: "headers", cookie: "cookies" };

function sourceValue(input: SdkCallInput, wanted: InputRow): unknown {
  if (wanted.in === "body") return undefined;
  const own = input[LOCATION[wanted.in]][wanted.wire];
  if (own !== undefined) return own;
  // The same name in the path or the query of the call that failed (an owner, a repo, a parent id).
  return input.path[wanted.wire] ?? input.query[wanted.wire];
}

/** The required inputs of `target` filled from `input`, or undefined when one cannot be filled. */
export function fillFrom(target: OperationRow, input: SdkCallInput): Partial<SdkCallInput> | undefined {
  const args: { path?: Record<string, unknown>; query?: Record<string, unknown>; headers?: Record<string, string>; cookies?: Record<string, unknown> } = {};
  for (const wanted of target.inputs) {
    if (!wanted.required) continue;
    if (wanted.in === "body") return undefined;
    const value = sourceValue(input, wanted);
    if (value === undefined || value === null || value === "") return undefined;
    const where = LOCATION[wanted.in];
    if (where === "headers") (args.headers ??= {})[wanted.wire] = String(value);
    else (args[where] ??= {})[wanted.wire] = value;
  }
  if (target.body?.required) return undefined;
  return args;
}

/** Next steps built from the row's links with every required input filled from `input`; a step that cannot be filled is dropped. */
export async function nextSteps(row: OperationRow, reason: FailureReason, input: SdkCallInput, table: TableSource): Promise<NextStep[]> {
  const links = row.links;
  const targets: OpKey[] = [];
  if (reason === "not_found") {
    for (const feed of links?.feeds ?? []) if (feed.input.startsWith("path:")) targets.push(feed.from);
    // The list holds the id of an item route (`/orders/{id}`). A route that ends in a word (a create, a collection or
    // a sub-resource) was not found because a path input above it is wrong, and its own list sits under that same
    // input, so it cannot help: the feeds name the lists that do.
    if (links?.list && /\}$/.test(row.path)) targets.push(links.list);
  } else if (reason === "outcome_unknown") {
    if (links?.get) targets.push(links.get);
    if (links?.list) targets.push(links.list);
  } else if (reason === "conflict") {
    if (links?.get) targets.push(links.get);
  }
  const steps: NextStep[] = [];
  const seen = new Set<OpKey>();
  for (const key of targets) {
    if (seen.has(key) || key === row.key) continue;
    seen.add(key);
    let target: OperationRow | undefined;
    try {
      target = await table.operation(key);
    } catch {
      target = undefined;
    }
    if (!target) continue;
    const args = fillFrom(target, input);
    if (args) steps.push({ op: key, args });
  }
  const identity = table.identity;
  if (reason === "auth_missing" || reason === "auth_rejected") {
    steps.push({ text: reason === "auth_missing" ? `set ${identity.credentialEnv} or store a credential with ${identity.bins.cli} auth login` : `check the credential in ${identity.credentialEnv} or the active profile` });
  }
  return steps;
}
