// The org score (design PR 10 sections 3.8 and 4.11, stage S acceptance): a property test over 2,000 seeded random
// check lists, plus the worked cases of 4.11.
import { describe, expect, it } from "vitest";
import { MIN_MEASURED_SHARE, SCORE_ALGORITHM, score, type CheckOutcome, type CheckResult, type CheckWeight, type OrgScore } from "../src/org/judged/score.js";
import { seededRandom } from "../src/stats/index.js";

const OUTCOMES: readonly CheckOutcome[] = ["pass", "partial", "fail", "not-applicable", "unknown"];
const WEIGHTS: readonly CheckWeight[] = [10, 7.5, 5, 2.5];

function check(outcome: CheckOutcome, weight: CheckWeight, id = "c"): CheckResult {
  return { id, family: "", outcome, basis: "finding", weight, note: "", evidence: [], findings: [], judged: [], notJudged: [] };
}

function randomChecks(random: () => number): CheckResult[] {
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  // Lists from empty to 40 checks; some lean to unknown so both sides of the 60 percent bar are well covered.
  const length = Math.floor(random() * 41);
  const unknownBias = random();
  return Array.from({ length }, (_, index) => check(random() < unknownBias * 0.6 ? "unknown" : pick(OUTCOMES), pick(WEIGHTS), `c${index}`));
}

const bytes = (value: OrgScore): string => JSON.stringify(value);

describe("score properties over 2,000 seeded random check lists", () => {
  const random = seededRandom("org-score-v1");
  const lists = Array.from({ length: 2_000 }, () => randomChecks(random));

  it("is null exactly when measuredShare is under 0.6, and covers both sides", () => {
    let nulls = 0;
    for (const list of lists) {
      const result = score(list);
      expect(result.value === null).toBe(result.measuredShare < MIN_MEASURED_SHARE);
      if (result.value === null) {
        nulls += 1;
        expect(result.nullBecause).toMatch(/^\d+ percent of the checks could be measured; 60 percent are needed$/);
      } else {
        expect(result.nullBecause).toBeUndefined();
        expect(result.value).toBeGreaterThanOrEqual(0);
        expect(result.value).toBeLessThanOrEqual(100);
        expect(Math.round(result.value * 10)).toBe(result.value * 10);
      }
    }
    expect(nulls).toBeGreaterThan(200);
    expect(lists.length - nulls).toBeGreaterThan(200);
  });

  it("adding an unknown check never changes a value that stays non-null", () => {
    let compared = 0;
    for (const [index, list] of lists.entries()) {
      const before = score(list);
      const after = score([...list, check("unknown", WEIGHTS[index % WEIGHTS.length]!, "added")]);
      expect(after.unknownWeight).toBe(before.unknownWeight + WEIGHTS[index % WEIGHTS.length]!);
      if (before.value !== null && after.value !== null) {
        expect(after.value).toBe(before.value);
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(200);
  });

  it("adding a not-applicable check changes nothing but its own count", () => {
    for (const [index, list] of lists.entries()) {
      const before = score(list);
      const after = score([...list, check("not-applicable", WEIGHTS[index % WEIGHTS.length]!, "added")]);
      expect({ ...after, counts: { ...after.counts, "not-applicable": after.counts["not-applicable"] - 1 } }).toEqual(before);
    }
  });

  it("is pure: the same input gives the same bytes, in any order, and the input is not changed", () => {
    for (const list of lists.slice(0, 500)) {
      const frozen = JSON.stringify(list);
      const first = bytes(score(list));
      expect(bytes(score(JSON.parse(frozen) as CheckResult[]))).toBe(first);
      expect(bytes(score([...list].reverse()))).toBe(first);
      expect(JSON.stringify(list)).toBe(frozen);
    }
  });
});

describe("score cases", () => {
  it("weights pass 1, partial 0.5 and fail 0, and leaves unknown out of the value", () => {
    const result = score([check("pass", 10), check("partial", 10), check("fail", 5), check("unknown", 5), check("not-applicable", 10)]);
    expect(result).toEqual({
      schema: "lockstep.org-score/v1",
      algorithmVersion: SCORE_ALGORITHM,
      measuredShare: 0.833,
      measuredWeight: 25,
      unknownWeight: 5,
      value: 60,
      counts: { pass: 1, partial: 1, fail: 1, "not-applicable": 1, unknown: 1 },
    });
  });

  it("gives null with the reason under 60 percent, and at exactly 60 percent gives a number", () => {
    expect(score([check("pass", 5), check("unknown", 5)])).toMatchObject({ value: null, measuredShare: 0.5, nullBecause: "50 percent of the checks could be measured; 60 percent are needed" });
    expect(score([check("pass", 7.5), check("unknown", 5)])).toMatchObject({ value: 100, measuredShare: 0.6 });
    expect(score([])).toMatchObject({ value: null, measuredShare: 0, nullBecause: "0 percent of the checks could be measured; 60 percent are needed" });
    expect(score([check("not-applicable", 10)])).toMatchObject({ value: null, measuredShare: 0 });
  });

  it("throws on an algorithm version, an outcome or a weight it does not know", () => {
    expect(() => score([check("pass", 10)], 2)).toThrow(/unknown algorithm version 2/);
    expect(() => score([{ ...check("pass", 10), outcome: "green" as CheckOutcome }])).toThrow(/unknown outcome green/);
    expect(() => score([{ ...check("pass", 10), weight: 3 as CheckWeight }])).toThrow(/weight 3/);
  });

  it("has no letter grade, band or color in its output", () => {
    const text = bytes(score([check("pass", 10), check("fail", 7.5)]));
    expect(text).not.toMatch(/grade|band|color|colour|"[A-F][+-]?"/i);
  });
});
