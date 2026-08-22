import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPARE_FAMILIES, COMPARE_INSTRUMENTS } from "../src/compare-spec.js";
import { SCORECARD_PATH, scorecardIssues } from "../src/compare-scorecard.js";

describe("C7 scorecard", () => {
  it("has one page whose cells link to evidence and match limitations", () => {
    const scorecard = readFileSync(resolve(SCORECARD_PATH), "utf8");
    const limitations = readFileSync(resolve("docs/limitations.md"), "utf8");
    expect(scorecardIssues(scorecard)).toEqual([]);
    for (const id of COMPARE_INSTRUMENTS) {
      expect(scorecard).toMatch(new RegExp(`\\| ${id} `));
    }
    for (const family of COMPARE_FAMILIES) {
      expect(scorecard).toContain(family);
    }
    expect(limitations).toContain("NOT COMPARABLE");
    expect(limitations).toContain("25/27");
    expect(limitations).toContain("21/27");
    expect(limitations).toContain("adyen");
    expect(limitations).toContain("resend");
    expect(limitations).toMatch(/SDK lag varies from zero to over a year/);
    expect(limitations).not.toMatch(/11ms regenerate.*median/);
  });
});
