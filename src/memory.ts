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
  fullCollection();
}

/** Garbage a large heap may gather between two collections before the next step collects it first. */
export const GROWTH_BYTES = 256 * 1024 * 1024;

/** The heap in use right after the last collection this file ran. */
let floor = 0;

/** How many collections this file has run. Tests read it; nothing else does. */
export let collections = 0;

function fullCollection(): void {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as unknown;
  if (typeof gc !== "function") return;
  (gc as () => void)();
  collections += 1;
  floor = getHeapStatistics().used_heap_size;
}

/**
 * `collectGarbage` for a loop of steps that each leave a lot behind (one compiler pass per generated file):
 * it collects only when the heap is large and has grown by `growthBytes` since the last collection, so a
 * loop over hundreds of small files collects a few times, not once per file. On Stripe the packaging step
 * parses the 5 MB sdk.ts three times and every parse leaves its syntax tree behind; without this the heap
 * grew by 1.2 GB before V8 collected on its own, and that growth was the peak resident memory of `generate`.
 */
export function collectGrowth(growthBytes = thresholds.growthBytes, aboveBytes = thresholds.largeHeapBytes): void {
  const used = getHeapStatistics().used_heap_size;
  if (used < aboveBytes || used - floor < growthBytes) return;
  fullCollection();
}

/** What `collectGrowth` uses when its caller names no numbers. */
let thresholds = { largeHeapBytes: LARGE_HEAP_BYTES, growthBytes: GROWTH_BYTES };

/**
 * Tests only: other numbers for the callers of `collectGrowth` that name none, so a test can put a small
 * kit's packaging step in the state a Stripe-sized kit puts it in. Returns the function that puts them back.
 */
export function setCollectionThresholds(next: { largeHeapBytes: number; growthBytes: number }): () => void {
  const previous = thresholds;
  thresholds = next;
  return () => {
    thresholds = previous;
  };
}
