import { describe, expect, it } from "vitest";
import { seededRandom, seededShuffle, stratifiedSample, wilson, wilsonLower } from "../src/stats/index.js";

describe("wilson", () => {
  // Hand-computed with z = 1.96: centre = (p + z^2/2n) / (1 + z^2/n),
  // half = z * sqrt(p(1-p)/n + z^2/4n^2) / (1 + z^2/n).
  const cases: Array<[successes: number, n: number, lower: number, upper: number]> = [
    [30, 30, 0.8865, 1],
    [0, 10, 0, 0.2775],
    [5, 10, 0.2366, 0.7634],
    [9, 10, 0.5958, 0.9821],
    [1, 1, 0.2065, 1],
    [150, 150, 0.9750, 1],
  ];
  for (const [successes, n, lower, upper] of cases) {
    it(`${successes} of ${n}`, () => {
      const interval = wilson(successes, n);
      expect(interval.point).toBeCloseTo(successes / n, 10);
      expect(interval.lower).toBeCloseTo(lower, 3);
      expect(interval.upper).toBeCloseTo(upper, 3);
      expect(interval.n).toBe(n);
      expect(wilsonLower(successes, n)).toBe(interval.lower);
    });
  }

  it("30 of 30 cannot clear 0.9: the bar must be reachable", () => {
    expect(wilsonLower(30, 30)).toBeLessThan(0.9);
    expect(wilsonLower(30, 30)).toBeGreaterThan(0.886);
  });

  it("n = 0 says every rate is possible", () => {
    expect(wilson(0, 0)).toEqual({ point: 0, lower: 0, upper: 1, n: 0 });
  });

  it("refuses counts that cannot be", () => {
    expect(() => wilson(3, 2)).toThrow(RangeError);
    expect(() => wilson(-1, 2)).toThrow(RangeError);
    expect(() => wilson(1.5, 2)).toThrow(RangeError);
  });
});

describe("seeded sampling", () => {
  it("the same seed gives the same sequence and a different seed does not", () => {
    const a = seededRandom("seed-1");
    const b = seededRandom("seed-1");
    const c = seededRandom("seed-2");
    const seqA = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(seqA);
    expect([c(), c(), c()]).not.toEqual(seqA);
    for (const value of seqA) expect(value >= 0 && value < 1).toBe(true);
  });

  it("shuffle keeps every item and is stable for a seed", () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    const one = seededShuffle(items, "x");
    expect([...one].sort((a, b) => a - b)).toEqual(items);
    expect(seededShuffle(items, "x")).toEqual(one);
    expect(one).not.toEqual(items);
  });

  const routes = [
    ...Array.from({ length: 30 }, (_, i) => ({ id: `get-${i}`, verb: "GET" })),
    ...Array.from({ length: 8 }, (_, i) => ({ id: `post-${i}`, verb: "POST" })),
    ...Array.from({ length: 2 }, (_, i) => ({ id: `delete-${i}`, verb: "DELETE" })),
  ];

  it("a stratified sample is the same for the same seed", () => {
    const first = stratifiedSample(routes, (row) => row.verb, { seed: "s", total: 10 });
    const second = stratifiedSample(routes, (row) => row.verb, { seed: "s", total: 10 });
    expect(second).toEqual(first);
    const other = stratifiedSample(routes, (row) => row.verb, { seed: "t", total: 10 });
    expect(other.map((row) => row.sample.map((item) => item.id))).not.toEqual(first.map((row) => row.sample.map((item) => item.id)));
  });

  it("total splits in proportion with at least one per stratum", () => {
    const strata = stratifiedSample(routes, (row) => row.verb, { seed: "s", total: 10 });
    expect(strata.map((row) => row.key)).toEqual(["DELETE", "GET", "POST"]);
    expect(strata.map((row) => row.population)).toEqual([2, 30, 8]);
    const sizes = Object.fromEntries(strata.map((row) => [row.key, row.sample.length]));
    expect(sizes.DELETE).toBeGreaterThanOrEqual(1);
    expect(sizes.POST).toBeGreaterThanOrEqual(1);
    expect(sizes.GET).toBeGreaterThan(sizes.POST!);
    expect(strata.reduce((sum, row) => sum + row.sample.length, 0)).toBe(10);
    for (const row of strata) for (const item of row.sample) expect(item.verb).toBe(row.key);
  });

  it("perStratum takes that many from each stratum, capped by its size", () => {
    const strata = stratifiedSample(routes, (row) => row.verb, { seed: "s", perStratum: 3 });
    expect(strata.map((row) => row.sample.length)).toEqual([2, 3, 3]);
  });

  it("adding a stratum does not change another stratum's sample", () => {
    const before = stratifiedSample(routes, (row) => row.verb, { seed: "s", perStratum: 3 });
    const after = stratifiedSample([...routes, { id: "put-0", verb: "PUT" }], (row) => row.verb, { seed: "s", perStratum: 3 });
    expect(after.find((row) => row.key === "GET")).toEqual(before.find((row) => row.key === "GET"));
  });

  it("needs exactly one of perStratum and total", () => {
    expect(() => stratifiedSample(routes, (row) => row.verb, { seed: "s" })).toThrow(/exactly one/);
    expect(() => stratifiedSample(routes, (row) => row.verb, { seed: "s", total: 2, perStratum: 1 })).toThrow(/exactly one/);
  });
});
