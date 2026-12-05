/**
 * One deadline per invocation (design-pr7 decision 7): retries, waits for Retry-After and pages all spend the same
 * budget. The signal aborts when the budget runs out, when the caller cancels, or when a parent signal aborts; the
 * abort reason says which, so a bridge can tell a timeout from an interruption.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */

export type DeadlineReason = "timeout" | "interrupted" | "cancelled";

export interface Deadline {
  readonly signal: AbortSignal;
  remainingMs(): number;
  expired(): boolean;
  cancel(reason: "interrupted" | "cancelled"): void;
  /** Why the signal aborted; undefined while it has not. */
  readonly reason: DeadlineReason | undefined;
  elapsedMs(): number;
}

const DEADLINE_ABORT = Symbol.for("lockstep.kit-runtime.deadline");

/** The abort reason a deadline's signal carries. */
export interface DeadlineAbort { readonly [DEADLINE_ABORT]: DeadlineReason; readonly message: string }

function abortOf(reason: DeadlineReason): DeadlineAbort {
  return { [DEADLINE_ABORT]: reason, message: reason === "timeout" ? "the time budget ran out" : reason === "interrupted" ? "interrupted" : "cancelled" };
}

/** Which deadline reason an abort reason (or an error caused by one) carries; undefined when it is not a deadline's. */
export function deadlineReasonOf(value: unknown): DeadlineReason | undefined {
  for (let at = value, hops = 0; at !== null && typeof at === "object" && hops < 4; hops += 1) {
    const own = (at as Record<symbol, unknown>)[DEADLINE_ABORT];
    if (own === "timeout" || own === "interrupted" || own === "cancelled") return own;
    at = (at as { cause?: unknown }).cause;
  }
  return undefined;
}

/** A budget of `totalMs` from now. A parent abort ends it as "cancelled" unless the parent's reason says otherwise. */
export function createDeadline(totalMs: number, parent?: AbortSignal): Deadline {
  const start = performance.now();
  const budget = Number.isFinite(totalMs) && totalMs > 0 ? totalMs : 0;
  const controller = new AbortController();
  let reason: DeadlineReason | undefined;
  const end = (why: DeadlineReason): void => {
    if (reason !== undefined) return;
    reason = why;
    clearTimeout(timer);
    parent?.removeEventListener("abort", onParent);
    controller.abort(abortOf(why));
  };
  const timer = setTimeout(() => end("timeout"), budget);
  // A pending deadline never keeps the process alive.
  (timer as { unref?: () => void }).unref?.();
  const onParent = (): void => end(deadlineReasonOf(parent?.reason) ?? "cancelled");
  if (parent?.aborted) onParent();
  else parent?.addEventListener("abort", onParent, { once: true });
  if (budget === 0) end("timeout");
  return {
    signal: controller.signal,
    remainingMs: () => (reason !== undefined ? 0 : Math.max(0, budget - (performance.now() - start))),
    expired: () => reason !== undefined || performance.now() - start >= budget,
    cancel: (why) => end(why),
    get reason() {
      return reason;
    },
    elapsedMs: () => performance.now() - start,
  };
}
