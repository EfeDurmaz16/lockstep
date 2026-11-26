import { getHeapStatistics } from "node:v8";
import { describe, expect, it } from "vitest";
import * as memory from "../src/memory.js";
import { compileTsSdkModules } from "../src/ts-sdk-modules.js";

describe("collecting garbage between large steps", () => {
  it("collectGrowth collects when a large heap has grown, and not again until it grows again", () => {
    const before = memory.collections;
    // A heap below the floor for "large" is left alone, whatever it gathered.
    memory.collectGrowth(0, Number.MAX_SAFE_INTEGER);
    expect(memory.collections).toBe(before);
    // Large (any heap is above 0 bytes) and grown by more than nothing: one collection.
    memory.collectGrowth(0, 0);
    expect(memory.collections).toBe(before + 1);
    // Right after a collection the heap has not grown by a gigabyte, so the next step does not collect.
    memory.collectGrowth(1024 * 1024 * 1024, 0);
    expect(memory.collections).toBe(before + 1);
    // It grows; the step after that collects.
    const held = Array.from({ length: 64 }, () => new Array<number>(128 * 1024).fill(1));
    memory.collectGrowth(16 * 1024 * 1024, 0);
    expect(held).toHaveLength(64);
    expect(memory.collections).toBe(before + 2);
  });

  it("the packaging step asks before every compiler pass, so a large kit's syntax trees do not pile up", () => {
    // Every pass parses its module again. With the "large heap" floor at this heap's own size the step is
    // in the state a Stripe-sized kit puts it in, and it must collect at least once across the passes.
    const module = `export const table: Record<string, number> = { ${Array.from({ length: 4000 }, (_, index) => `k${index}: ${index}`).join(", ")} };\n`;
    const files = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`sdk/part${index}.ts`, module]));
    const before = memory.collections;
    const restore = memory.setCollectionThresholds({ largeHeapBytes: getHeapStatistics().used_heap_size >> 1, growthBytes: 1024 * 1024 });
    try {
      const emitted = compileTsSdkModules(files);
      expect(Object.keys(emitted)).toHaveLength(12);
    } finally {
      restore();
    }
    expect(memory.collections).toBeGreaterThan(before);
  });
});
