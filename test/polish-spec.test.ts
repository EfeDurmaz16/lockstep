import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("polish instrument spec", () => {
  const spec = readFileSync(resolve("docs/polish-spec.md"), "utf8");

  it("is a new instrument and says why it is not the closed panel", () => {
    expect(spec).toContain("This is a new instrument.");
    expect(spec).toContain("It is not the closed blind aesthetic panel.");
    expect(spec).toContain("No opponent.");
    expect(spec).toContain("No comparison.");
    expect(spec).toContain("No ship vote.");
    expect(spec).toContain("Absolute scale.");
    expect(spec).toContain("Lower is better.");
    expect(spec).not.toContain("which would you ship");
  });

  it("freezes the seven question families before a score", () => {
    for (const id of ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6", "Q7"]) {
      expect(spec).toContain(id);
    }
  });
});
