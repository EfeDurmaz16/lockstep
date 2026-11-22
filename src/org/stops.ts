/** The one rule for which errors end a run instead of one read: readers that go on after a failed file use it. */
import { RateLimited } from "./github.js";
import { OfflineMiss } from "./store.js";
import { BudgetSpent } from "./types.js";

/** Errors that mean the run itself must stop (a spent budget, a rate limit, an offline miss), not that one file is unreadable. */
export function stopsTheRun(error: unknown): boolean {
  return error instanceof BudgetSpent || error instanceof RateLimited || error instanceof OfflineMiss;
}
