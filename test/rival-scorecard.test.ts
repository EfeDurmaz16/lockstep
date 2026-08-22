import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("R5 rival scorecard", () => {
  it("links every axis and does not outrun the cells", () => {
    const page = readFileSync(resolve("experiments/rival/SCORECARD.md"), "utf8");
    expect(page).toContain("47/48");
    expect(page).toContain("MBF is **0/7**");
    expect(page).toContain("21/27");
    expect(page).toContain("NOT COMPARABLE");
    expect(page).toContain("missing from C4");
    expect(page).toContain("[R2](b-model/REPORT.md)");
    expect(page).toContain("[R4](final-panel/REPORT.md)");
    expect(page).toContain("[MECH2](MECH2.md)");
    expect(page).toContain("tie, not a win");
    expect(page).not.toContain("—");
    const limits = readFileSync(resolve("docs/limitations.md"), "utf8");
    expect(limits).toContain("47/48");
    expect(limits).toContain("0/7");
    expect(limits).toContain("experiments/rival/SCORECARD.md");
  });
});

describe("R6 cheap leftover", () => {
  it("records that nothing cheap was fixed", () => {
    const page = readFileSync(resolve("experiments/rival/R6.md"), "utf8");
    expect(page).toContain("no item as fixable and cheap");
    expect(page).toContain("paginate");
    expect(page).toContain("No axis was re-measured");
    expect(page).not.toContain("—");
  });
});
