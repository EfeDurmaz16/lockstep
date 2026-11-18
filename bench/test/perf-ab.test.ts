// Paired A/B math (design 4.6): the ratio is the median of per-round ratios; low and high are a 95%
// Student t interval on the mean of the log ratios; rule 1 calls head slower only when the whole
// interval is above 1. Hand-computed values.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pairedRatio, roundOrder, tQuantile, type PerfSample } from "../perf/ab.js";
import { loadBudgets, recordPerf, type PerfResult } from "../perf/budget.js";

const samples = (side: PerfSample["side"], walls: number[]): PerfSample[] => walls.map((wallS, round) => ({ side, round, wallS, rssMb: 100 * (round + 1), exit: 0 }));

describe("paired ratio", () => {
  it("is exact when every round has the same ratio", () => {
    const result = pairedRatio(samples("base", [1, 2, 4]), samples("head", [2, 4, 8]));
    expect(result.ratio).toBeCloseTo(2);
    expect(result.low).toBeCloseTo(2);
    expect(result.high).toBeCloseTo(2);
    expect(result.n).toBe(3);
  });

  it("uses the median of per-round ratios and a t interval on the log ratios", () => {
    // ratios 1.0, 1.2, 1.1: logs 0, 0.18232, 0.09531; mean 0.09254; sd 0.09118; t(2) = 4.303
    const result = pairedRatio(samples("base", [10, 10, 10]), samples("head", [10, 12, 11]));
    expect(result.ratio).toBeCloseTo(1.1);
    const half = 4.303 * (0.091168 / Math.sqrt(3));
    expect(result.low).toBeCloseTo(Math.exp(0.092544 - half), 3);
    expect(result.high).toBeCloseTo(Math.exp(0.092544 + half), 3);
    // the interval spans 1, so rule 1 would not call head slower
    expect(result.low).toBeLessThan(1);
  });

  it("pairs by round and skips rounds a side is missing", () => {
    const head = samples("head", [3, 3]).filter((entry) => entry.round === 1);
    const result = pairedRatio(samples("base", [1, 1.5]), head);
    expect(result.n).toBe(1);
    expect(result.ratio).toBeCloseTo(2);
  });

  it("rotates the side order every round", () => {
    expect(roundOrder(["base", "head", "anchor"], 0)).toEqual(["base", "head", "anchor"]);
    expect(roundOrder(["base", "head", "anchor"], 1)).toEqual(["head", "anchor", "base"]);
    expect(roundOrder(["base", "head", "anchor"], 3)).toEqual(["base", "head", "anchor"]);
    expect(tQuantile(1)).toBeCloseTo(12.706);
    expect(tQuantile(60)).toBeCloseTo(1.96);
  });
});

describe("budgets and the recorded result", () => {
  it("budgets.json names the three generate budgets AR-02 reads, against anchor fa44b9b", () => {
    const file = loadBudgets();
    expect(file.anchor).toBe("fa44b9b");
    expect(file.budgets.map((budget) => budget.id).sort()).toEqual(["generate-github", "generate-petstore", "generate-polar"]);
    for (const budget of file.budgets) expect(budget.anchor.maxRatio).toBe(1.15);
  });

  it("a run replaces the entries of the budgets it ran and keeps the others", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "bench-perf-test-"));
    const entry = (budget: string, ratio: number): PerfResult => ({ budget, headVsAnchor: { ratio, low: ratio, high: ratio, within: ratio <= 1.15, due: false }, samples: [], ok: true, note: "" });
    recordPerf([entry("generate-github", 5), entry("generate-polar", 3)], { cacheDir, commit: "a" });
    recordPerf([entry("generate-polar", 2)], { cacheDir, commit: "b" });
    const recorded = JSON.parse(readFileSync(join(cacheDir, "last-perf.json"), "utf8")) as Array<PerfResult & { commit: string }>;
    rmSync(cacheDir, { recursive: true, force: true });
    expect(recorded.map((row) => [row.budget, row.headVsAnchor?.ratio, row.commit])).toEqual([
      ["generate-github", 5, "a"],
      ["generate-polar", 2, "b"],
    ]);
  });
});
