import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { renderCi } from "../src/audit.js";

describe("ci leftover workflow", () => {
  it("matches the recorded Harbor fail/pass proof", () => {
    const yml = readFileSync(resolve("experiments/ci/lockstep.yml"), "utf8");
    expect(yml).toBe(renderCi());
    expect(yml).toContain("pnpm lockstep audit --out lockstep-audit");
    const lie = readFileSync(resolve("experiments/ci/lie.txt"), "utf8");
    const pass = readFileSync(resolve("experiments/ci/pass.txt"), "utf8");
    expect(lie).toContain("exit 1");
    expect(lie).toMatch(/email: expected string, observed null/);
    expect(pass).toContain("0 findings");
    expect(pass).toContain("exit 0");
  });
});
