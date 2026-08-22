import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { HYPOTHESES_PATH, PARITY_CANDIDATES, hypothesisIssues } from "../src/parity-hypotheses.js";

describe("P2 hypotheses", () => {
  it("ranks every prompt candidate before any emitter change", () => {
    const markdown = readFileSync(resolve(HYPOTHESES_PATH), "utf8");
    expect(hypothesisIssues(markdown)).toEqual([]);
    expect(PARITY_CANDIDATES).toHaveLength(9);
    expect(markdown).toMatch(/H-params/);
    expect(markdown).toMatch(/operationId/);
    expect(markdown).toMatch(/0\/5/);
    expect(markdown).toMatch(/Do not copy vendor source/);
  });
});
