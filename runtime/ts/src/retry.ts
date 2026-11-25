import { RequestAbortedError } from "./errors.ts";

// When a failed attempt is sent again, and how long to wait first. R.1 keeps the template's numbers
// exactly (1 s doubling to 8 s, up to 20 percent jitter, Retry-After capped at 60 s, 2 retries).
// Stage R.2 moves them to CONSTANTS.contract.retry, whose values differ (design 4.1).

export const RETRY_DEFAULTS = {
  maxRetries: 2,
  initialDelayMs: 1000,
  maxDelayMs: 8000,
  jitter: 0.2,
  retryAfterCapMs: 60_000,
  statuses: [408, 409, 429],
  minServerStatus: 500,
  attemptHeader: "x-retry-count",
  shouldRetryHeader: "x-should-retry",
} as const;

export interface RetryContext {
  attempt: number;
  response?: Response;
  error?: unknown;
  retryAfter?: number;
}

export interface RetryPolicy {
  /** Delay before the next attempt. Return a non-negative number of milliseconds. */
  backoff?(context: RetryContext): number;
  /** Injectable clock boundary for deterministic tests. */
  sleep?(milliseconds: number, signal?: AbortSignal): Promise<void>;
  /** Optional wall-clock retry budget, including Retry-After sleeps. */
  maxElapsedTime?: number;
}

/** The idempotency header name every kit sends (IDEMPOTENCY_HEADER in src/ir.ts). */
export const IDEMPOTENCY_HEADER = "idempotency-key";

/** Every method except GET and QUERY may change state (SAFE_METHODS in src/ir.ts). */
export function isUnsafe(method: string): boolean {
  return method !== "GET" && method !== "QUERY";
}

/**
 * On an unsafe call, the caller's key (the idempotencyKey option, else a header of that name in any
 * case) is sent once, under the lower-case header name, and reused on every retry. Returns the key.
 */
export function applyIdempotencyKey(headers: Record<string, string>, unsafe: boolean, idempotencyKey: string | undefined): string | undefined {
  if (!unsafe) return undefined;
  const existing = Object.keys(headers).find((key) => key.toLowerCase() === IDEMPOTENCY_HEADER);
  const supplied = idempotencyKey ?? (existing === undefined ? undefined : headers[existing]);
  if (existing !== undefined) delete headers[existing];
  if (supplied !== undefined) headers[IDEMPOTENCY_HEADER] = String(supplied);
  return headers[IDEMPOTENCY_HEADER];
}

/**
 * How many retries one call may make. The key is a ceiling on the budget, not a default the caller can
 * raise past: an unsafe write the spec does not call idempotent, sent without a key, has nothing to
 * dedupe on, so an ambiguous 429 or 5xx is handed back rather than replayed.
 */
export function retryLimit(input: { unsafe: boolean; idempotent: boolean; hasKey: boolean; requestMaxRetries: number | undefined; clientMaxRetries: number | undefined }): number {
  const { unsafe, idempotent, hasKey } = input;
  const requested = input.requestMaxRetries ?? input.clientMaxRetries ?? (idempotent || (unsafe && hasKey) ? RETRY_DEFAULTS.maxRetries : 0);
  if (!Number.isInteger(requested) || requested < 0) throw new TypeError("maxRetries must be a non-negative integer");
  return unsafe && !idempotent && !hasKey ? 0 : requested;
}

/** Milliseconds the server asked to wait: retry-after-ms, then retry-after as seconds or an HTTP date. */
export function parseRetryAfter(headers: Record<string, string>): number | undefined {
  const rawMs = headers["retry-after-ms"] ?? headers["Retry-After-Ms"];
  if (rawMs !== undefined && rawMs.trim() !== "") {
    const ms = Number(rawMs);
    if (Number.isFinite(ms) && ms >= 0) return ms;
  }
  const raw = headers["retry-after"] ?? headers["Retry-After"];
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw.trim())) return undefined;
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : undefined;
}

/** Exponential backoff for attempt n (zero based): min(1000 * 2^n, 8000), less up to 20 percent jitter. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const baseDelay = Math.min(RETRY_DEFAULTS.initialDelayMs * 2 ** attempt, RETRY_DEFAULTS.maxDelayMs);
  return Math.max(0, baseDelay - random() * RETRY_DEFAULTS.jitter * baseDelay);
}

/** The wait before retrying a response: the server's Retry-After (capped), else backoff. */
export function responseDelay(attempt: number, retryAfter: number | undefined, random: () => number = Math.random): number {
  return retryAfter !== undefined ? Math.min(RETRY_DEFAULTS.retryAfterCapMs, retryAfter) : backoffDelay(attempt, random);
}

/** Whether a response status may be retried. The server's x-should-retry verdict wins over the status table. */
export function retryableStatus(status: number, headers: Record<string, string>): boolean {
  const verdict = (headers[RETRY_DEFAULTS.shouldRetryHeader] ?? "").toLowerCase();
  if (verdict === "true") return true;
  if (verdict === "false") return false;
  return (RETRY_DEFAULTS.statuses as readonly number[]).includes(status) || status >= RETRY_DEFAULTS.minServerStatus;
}

/** Wait between attempts. A caller abort ends the wait with RequestAbortedError. */
export async function sleep(milliseconds: number, signal: AbortSignal | undefined, policy: RetryPolicy | undefined): Promise<void> {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) throw new TypeError("retry delay must be a non-negative number");
  if (policy?.sleep) return policy.sleep(milliseconds, signal);
  if (signal?.aborted) throw new RequestAbortedError(signal.reason);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    const abort = () => { clearTimeout(timer); reject(new RequestAbortedError(signal?.reason)); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal) setTimeout(() => signal.removeEventListener("abort", abort), milliseconds);
  });
}
