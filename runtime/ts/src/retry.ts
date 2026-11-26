import type { RuntimeContract } from "./descriptor.ts";
import { RequestAbortedError } from "./errors.ts";

// When a failed attempt is sent again and how long to wait first (design 5.2). Every number comes from
// runtime/contract.json through the kit constants: backoff, jitter, Retry-After forms and their cap, the
// total delay of one call, and the client-wide retry budget.

/** The header an operation that declares none uses for a caller's key (IDEMPOTENCY_HEADER in src/ir.ts). */
export const IDEMPOTENCY_HEADER = "idempotency-key";

type HeaderSource = Headers | Readonly<Record<string, string>>;

function headerOf(headers: HeaderSource, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === lower) return value;
  return undefined;
}

/** min(initialDelayMs * 2^attempt, maxDelayMs) * (1 - random * jitter); attempt 0 is the first retry. */
export function backoffDelay(contract: RuntimeContract, attempt: number, random: () => number = Math.random): number {
  const base = Math.min(contract.retry.initialDelayMs * 2 ** attempt, contract.retry.maxDelayMs);
  return base * (1 - random() * contract.retry.jitter);
}

/** The wait the server asked for: retry-after-ms, then retry-after as seconds or an HTTP date; capped. */
export function retryAfterMs(contract: RuntimeContract, headers: HeaderSource, nowMs: number = Date.now()): number | undefined {
  const cap = contract.retry.retryAfterCapMs;
  const ms = headerOf(headers, contract.retry.headers.retryAfterMs)?.trim();
  if (ms) {
    const value = Number(ms);
    if (Number.isFinite(value) && value >= 0) return Math.min(value, cap);
  }
  const raw = headerOf(headers, contract.retry.headers.retryAfter)?.trim();
  if (!raw) return undefined;
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.min(Number(raw) * 1000, cap);
  // A negative or otherwise numeric value is no HTTP date, though Date.parse reads "-1" as year -1: back off instead.
  if (/^[+-]?\d/.test(raw)) return undefined;
  const when = Date.parse(raw);
  return Number.isFinite(when) ? Math.min(Math.max(0, when - nowMs), cap) : undefined;
}

/** The wait before retry number `attempt` (0 based): the server's ask, else backoff. */
export function retryDelay(contract: RuntimeContract, attempt: number, headers: HeaderSource | undefined, random: () => number = Math.random, nowMs: number = Date.now()): number {
  const asked = headers ? retryAfterMs(contract, headers, nowMs) : undefined;
  return asked ?? backoffDelay(contract, attempt, random);
}

/** The client-wide budget: at most `maxRetries` retries in any `windowMs`. Shared by a client and its withOptions copies. */
export class RetryBudget {
  private readonly stamps: number[] = [];
  private readonly windowMs: number;
  private readonly maxRetries: number;
  constructor(contract: RuntimeContract) {
    this.windowMs = contract.retry.budget.windowMs;
    this.maxRetries = contract.retry.budget.maxRetries;
  }
  /** True and recorded when one more retry fits the window. */
  take(nowMs: number = Date.now()): boolean {
    while (this.stamps.length && this.stamps[0]! <= nowMs - this.windowMs) this.stamps.shift();
    if (this.stamps.length >= this.maxRetries) return false;
    this.stamps.push(nowMs);
    return true;
  }
}

/** Every method but GET and QUERY may change state (SAFE_METHODS in src/ir.ts). */
export function isUnsafe(method: string): boolean {
  const upper = method.toUpperCase();
  return upper !== "GET" && upper !== "QUERY";
}

export function isSafeMethod(method: string): boolean {
  return !isUnsafe(method);
}

function uuid4(): string {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** One key per logical call in when-declared mode: the contract prefix plus a UUID v4. */
export function mintIdempotencyKey(contract: RuntimeContract): string {
  return `${contract.idempotency.keyPrefix}${uuid4()}`;
}

/** Wait between attempts. A caller abort ends the wait with RequestAbortedError. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new RequestAbortedError({ message: "the request was aborted", cause: signal.reason }));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, Math.max(0, ms));
    const abort = (): void => {
      clearTimeout(timer);
      reject(new RequestAbortedError({ message: "the request was aborted", cause: signal?.reason }));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}
