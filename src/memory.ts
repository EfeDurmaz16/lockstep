import { getHeapStatistics, setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/** A heap this large is worth one full collection before a step that allocates a lot of its own. */
export const LARGE_HEAP_BYTES = 512 * 1024 * 1024;

/**
 * One full garbage collection when the heap holds more than `aboveBytes`. On a large spec (Stripe) each
 * emitter group and the strict typecheck allocate a gigabyte of short-lived objects; collecting what the
 * step before left behind keeps the next one inside the heap already committed instead of growing it, so
 * the peak resident memory is the largest step, not the sum. `--expose-gc` is set at run time; nothing else
 * changes. A small heap is left alone.
 */
export function collectGarbage(aboveBytes = LARGE_HEAP_BYTES): void {
  if (getHeapStatistics().used_heap_size < aboveBytes) return;
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as unknown;
  if (typeof gc === "function") (gc as () => void)();
}
