import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("R3 rival mechanical column", () => {
  it("sources every family-2 cell to a C4 file and leaves Fern missing", () => {
    const page = readFileSync(resolve("experiments/rival/MECH2.md"), "utf8");
    expect(page).toContain("Nothing new was run");
    expect(page).toContain("missing from C4");
    expect(page).toContain("../compare/mech/REPORT.md");
    expect(page).toContain("../compare/fresh/REPORT.md");
    expect(page).toContain("NOT COMPARABLE");
    expect(page).toContain("12/12");
    expect(page).toContain("50864");
    expect(page).toContain("110168");
    expect(page).toContain("378.5");
    expect(page).toContain("Harbor generate 11ms");
    expect(page).not.toContain("—");
    const mech = readFileSync(resolve("experiments/compare/mech/REPORT.md"), "utf8");
    expect(mech).toContain("| lockstep | lockstep | 144 |");
    expect(mech).toContain("| polar | commercial-generator | 50864 |");
    expect(mech).toContain("| openapi-generator-ts | free-generator | 276 |");
    const fresh = readFileSync(resolve("experiments/compare/fresh/REPORT.md"), "utf8");
    expect(fresh).toContain("| openai | commercial-generator | 13 | 15 | 12 | 378.5 |");
  });
});
