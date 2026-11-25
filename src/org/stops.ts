/** The one rule for which errors end a run instead of one read: readers that go on after a failed file use it. */
import { RateLimited } from "./github.js";
import { OfflineMiss } from "./store.js";
import { BudgetSpent } from "./types.js";

/** Errors that mean the run itself must stop (a spent budget, a rate limit, an offline miss), not that one file is unreadable. */
export function stopsTheRun(error: unknown): boolean {
  return error instanceof BudgetSpent || error instanceof RateLimited || error instanceof OfflineMiss;
}

/** How a run ended early: a rate limit (with GitHub's reset time when it gave one) or a spent budget. */
export interface RunStop {
  stoppedBy: "rate-limit" | "budget";
  detail: string;
  resetAt?: string;
}

/** The one classifier of a stop, for discovery and the candidate readers alike; undefined for any other error. */
export function stopOf(error: unknown): RunStop | undefined {
  if (error instanceof RateLimited) return { stoppedBy: "rate-limit", detail: error.message, ...(error.resetAt ? { resetAt: error.resetAt } : {}) };
  if (error instanceof BudgetSpent) return { stoppedBy: "budget", detail: error.message };
  return undefined;
}

/** A fault in Lockstep's own code: it is thrown as it is, never read as a network error or a stop. */
export function isCodeFault(error: unknown): boolean {
  return error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error instanceof SyntaxError;
}
