import { describe, expect, it } from "vitest";
import { maxWorkersFor } from "../vitest.config.js";

describe("Vitest worker cap", () => {
  it.each([
    [1, 1],
    [2, 1],
    [18, 9],
  ])("uses %i available CPUs to run at most %i workers", (available, expected) => {
    const workers = maxWorkersFor(available);
    const vitestDefault = Math.max(available - 1, 1);

    expect(workers).toBe(expected);
    expect(workers).toBeGreaterThanOrEqual(1);
    expect(workers).toBeLessThanOrEqual(vitestDefault);
  });
});
