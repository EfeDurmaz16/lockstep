/**
 * The attempts judge: how many requests one call caused, and whether sending it again was safe.
 *
 * Pure. `attemptReport` reads the recorded exchanges of one call window; `judgeAttempts` reads the
 * report and the context. No clock: the only times used are the recording server's own
 * `startedMs` and `durationMs`.
 *
 * Words:
 * - attempt: one request the subject sent inside the call window, in arrival order.
 * - repeat: an attempt that sends the same call again. In a plain call every attempt after the
 *   first is a repeat. In an iterate call the next page is not a repeat; only an attempt that
 *   follows a failed one is.
 * - key: the value of the idempotency header on the attempt.
 */
import type { ContractOperation } from "../contract/types.js";
import { contentDigest } from "../source/document.js";
import type { EvidenceRecord } from "../targets/types.js";
import { header } from "../wirekit/exchange.js";
import type { Attempt, AttemptReport, JudgeContext, RawIssue } from "./types.js";

/** The header name read when the operation declares none. */
export const DEFAULT_IDEMPOTENCY_HEADER = "idempotency-key";

/** Statuses a client is expected to send again after (LS-ATT-NO-RETRY). */
const RETRYABLE: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);
/** The 4xx statuses a retry is allowed after; any other 4xx will fail the same way again. */
const RETRY_ALLOWED_4XX: ReadonlySet<number> = new Set([408, 409, 429]);
/** A retry that comes sooner than this share of Retry-After ignored the header. */
const RETRY_AFTER_TOLERANCE = 0.8;

/** The header an idempotency key travels in for this operation, lower case. */
export function idempotencyHeaderOf(operation: ContractOperation): string {
  return (operation.node.retry.idempotencyHeader?.value ?? DEFAULT_IDEMPOTENCY_HEADER).toLowerCase();
}

/** Retry-After as delta-seconds. An HTTP date is not read: judging it would need a clock. */
function retryAfterSeconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return undefined;
  return Number(text);
}

/**
 * Every request of the window is an attempt of the call: a request to another route is still a
 * request the call caused (the route stage says it went to the wrong place).
 */
export function attemptReport(records: readonly EvidenceRecord[], operation: ContractOperation): AttemptReport {
  const keyHeader = idempotencyHeaderOf(operation);
  const ordered = [...records].sort((a, b) => a.exchange.seq - b.exchange.seq);
  const attempts: Attempt[] = ordered.map(({ exchange }, index) => {
    const key = header(exchange.request, keyHeader);
    return {
      n: index + 1,
      seq: exchange.seq,
      atMs: exchange.startedMs,
      method: exchange.request.method,
      path: exchange.request.path,
      ...(exchange.response ? { status: exchange.response.status } : {}),
      ...(exchange.fault ? { fault: exchange.fault } : {}),
      ...(key !== undefined && key !== "" ? { idempotencyKey: key } : {}),
      bodySha256: contentDigest(Buffer.from(exchange.request.bodyBase64, "base64")).slice("sha256:".length),
    };
  });
  let retryAfter: AttemptReport["retryAfter"];
  for (let index = 0; index + 1 < ordered.length; index += 1) {
    const { exchange } = ordered[index]!;
    const asked = exchange.response ? retryAfterSeconds(header(exchange.response, "retry-after")) : undefined;
    if (asked === undefined) continue;
    const answeredMs = exchange.startedMs + exchange.durationMs;
    retryAfter = { askedS: asked, waitedMs: Math.max(0, ordered[index + 1]!.exchange.startedMs - answeredMs) };
  }
  return { operationKey: operation.key, attempts, unsafe: operation.safety === "unsafe", ...(retryAfter ? { retryAfter } : {}) };
}

function failed(attempt: Attempt): boolean {
  return attempt.fault !== undefined || attempt.status === undefined || attempt.status >= 400;
}

/**
 * Requests the call may cause before a repeat is a defect: the case's own number; 1 for a flow
 * step (no case); unknown for an iterate call with no case (its page count is not known here).
 */
function allowedAttempts(ctx: JudgeContext): number | undefined {
  if (ctx.case) return Math.max(1, ctx.case.expect.request.maxAttempts);
  return ctx.call.mode === "iterate" ? undefined : 1;
}

/** Index pairs (earlier, later) where `later` sends the same request again. */
function repeats(report: AttemptReport, ctx: JudgeContext): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const paged = ctx.call.mode === "iterate";
  for (let index = 1; index < report.attempts.length; index += 1) {
    if (!paged || failed(report.attempts[index - 1]!)) out.push([index - 1, index]);
  }
  return out;
}

export function judgeAttempts(report: AttemptReport, ctx: JudgeContext): RawIssue[] {
  const attempts = report.attempts;
  const n = attempts.length;
  if (n === 0) return [];
  const issues: RawIssue[] = [];
  const operation = ctx.contract.operation(report.operationKey as Parameters<JudgeContext["contract"]["operation"]>[0]);
  const keyHeader = operation ? idempotencyHeaderOf(operation) : DEFAULT_IDEMPOTENCY_HEADER;
  const declaresKey = operation?.node.retry.idempotencyHeader !== undefined;
  const allowed = allowedAttempts(ctx);
  const keyed = attempts.filter((attempt) => attempt.idempotencyKey !== undefined);
  const mustKey = ctx.subject.idempotency === "when-declared" && declaresKey;
  const again = repeats(report, ctx);
  const issue = (code: RawIssue["code"], kind: string, rest: Partial<RawIssue>): void => {
    issues.push({ code, kind, stage: "attempts", side: "request", operationKey: report.operationKey, at: { in: "attempts" }, ...rest });
  };

  // An unsafe call sent more often than the call allows, with no key on any attempt: the API has
  // no way to tell the second send from a new order. Also a plain double send with no fault.
  // In when-declared mode on an operation that declares the header, the missing key is the defect
  // and is reported once, as LS-ATT-KEY-MISSING.
  if (report.unsafe && keyed.length === 0 && !mustKey && allowed !== undefined && n > allowed) {
    issue("LS-ATT-UNSAFE-REPEATED", "double-post", {
      expected: `${allowed} ${attempts[0]!.method} request${allowed === 1 ? "" : "s"}, or the same ${keyHeader} header on every one`,
      observed: `${n} ${attempts[0]!.method} requests with no ${keyHeader} header`,
      exchange: attempts[Math.min(allowed, n - 1)]!.seq,
    });
  }

  if (mustKey) {
    const missing = attempts.find((attempt) => attempt.idempotencyKey === undefined);
    if (missing) {
      issue("LS-ATT-KEY-MISSING", "key-missing", {
        at: { in: "attempts", name: keyHeader },
        expected: `a ${keyHeader} header on every attempt`,
        observed: `attempt ${missing.n} of ${n} has no ${keyHeader} header`,
        exchange: missing.seq,
      });
    }
    // A key is per call. Pages of an iterate call are different calls to the API, so only a repeat is compared.
    const unstable = again.find(([earlier, later]) => {
      const a = attempts[earlier]!.idempotencyKey;
      const b = attempts[later]!.idempotencyKey;
      return a !== undefined && b !== undefined && a !== b;
    });
    if (unstable) {
      issue("LS-ATT-KEY-UNSTABLE", "key-unstable", {
        at: { in: "attempts", name: keyHeader },
        expected: `the ${keyHeader} of attempt ${attempts[unstable[0]]!.n} on attempt ${attempts[unstable[1]]!.n}`,
        observed: `attempt ${attempts[unstable[1]]!.n} carries another ${keyHeader}`,
        exchange: attempts[unstable[1]]!.seq,
      });
    }
  }

  // Retry behavior is judged only where the engine planted the failure (the stand-in). On a live
  // target a 5xx is the API's own and nothing says how often it should be tried again.
  if (ctx.target.kind === "stand-in") {
    const maxRetries = ctx.call.options?.maxRetries;
    const first = attempts[0]!;
    const canRetry = !report.unsafe || first.idempotencyKey !== undefined;
    const retryable = first.fault !== undefined || first.status === undefined || RETRYABLE.has(first.status);
    if (n === 1 && canRetry && retryable && maxRetries !== undefined && maxRetries > 0) {
      issue("LS-ATT-NO-RETRY", "no-retry", {
        expected: `a second attempt after ${first.status ?? first.fault ?? "no response"} (maxRetries ${maxRetries})`,
        observed: "1 attempt",
        exchange: first.seq,
      });
    }
    const hopeless = again.find(([earlier]) => {
      const status = attempts[earlier]!.status;
      return attempts[earlier]!.fault === undefined && status !== undefined && status >= 400 && status < 500 && !RETRY_ALLOWED_4XX.has(status);
    });
    if (hopeless) {
      const status = attempts[hopeless[0]]!.status!;
      issue("LS-ATT-RETRIED-4XX", "retried-4xx", {
        at: { in: "attempts", name: String(status) },
        expected: `no further attempt after ${status}`,
        observed: `attempt ${attempts[hopeless[1]]!.n} repeats the request that got ${status}`,
        exchange: attempts[hopeless[1]]!.seq,
      });
    }
    if (report.retryAfter && report.retryAfter.waitedMs < report.retryAfter.askedS * 1000 * RETRY_AFTER_TOLERANCE) {
      issue("LS-ATT-RETRY-AFTER-IGNORED", "retry-after-ignored", {
        at: { in: "attempts", name: "retry-after" },
        expected: `at least ${Math.round(report.retryAfter.askedS * 1000 * RETRY_AFTER_TOLERANCE)} ms before the next attempt (Retry-After: ${report.retryAfter.askedS})`,
        observed: `${Math.round(report.retryAfter.waitedMs)} ms`,
      });
    }
    if (maxRetries !== undefined && allowed !== undefined && n > allowed + maxRetries) {
      issue("LS-ATT-TOO-MANY", "too-many-attempts", {
        expected: `at most ${allowed + maxRetries} attempts (maxRetries ${maxRetries})`,
        observed: `${n} attempts`,
        exchange: attempts[n - 1]!.seq,
      });
    }
  }

  const changed = again.find(([earlier, later]) => attempts[earlier]!.bodySha256 !== attempts[later]!.bodySha256);
  if (changed) {
    issue("LS-ATT-BODY-CHANGED", "body-changed", {
      at: { in: "body" },
      expected: `the body of attempt ${attempts[changed[0]]!.n} (sha256 ${attempts[changed[0]]!.bodySha256.slice(0, 12)})`,
      observed: `attempt ${attempts[changed[1]]!.n} sends another body (sha256 ${attempts[changed[1]]!.bodySha256.slice(0, 12)})`,
      exchange: attempts[changed[1]]!.seq,
    });
  }
  return issues;
}
