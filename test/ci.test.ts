import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { renderCi } from "../src/audit.js";

describe("ci leftover workflow", () => {
  it("matches the recorded Harbor fail/pass proof", () => {
    const yml = readFileSync(resolve("experiments/ci/lockstep.yml"), "utf8");
    expect(yml).toBe(renderCi());
    expect(yml).toContain("lockstep inspect");
    expect(yml).toContain("lockstep generate");
    expect(yml).toContain("lockstep check");
    expect(yml).not.toContain("pnpm lockstep");
    expect(yml).not.toContain("pnpm build");
    const lie = readFileSync(resolve("experiments/ci/lie.txt"), "utf8");
    const pass = readFileSync(resolve("experiments/ci/pass.txt"), "utf8");
    expect(lie).toContain("exit 1");
    expect(lie).toMatch(/email: expected string, observed null/);
    expect(pass).toContain("0 findings");
    expect(pass).toContain("exit 0");
  });
});
