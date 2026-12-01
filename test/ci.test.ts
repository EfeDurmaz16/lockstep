import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { renderRepositoryWorkflowExample } from "../src/ci-workflow.js";

describe("ci leftover workflow", () => {
  it("allows the esbuild install script under pnpm 11", () => {
    const workspace = readFileSync(resolve("pnpm-workspace.yaml"), "utf8");
    expect(workspace).toContain("allowBuilds:\n  esbuild: true");
    expect(workspace).not.toContain("onlyBuiltDependencies:");
  });

  it("ships the API-repository example from the same renderer", () => {
    // The copy-paste example used to be a hand-written file with unpinned actions.
    const example = readFileSync(resolve("examples/github/lockstep.yml"), "utf8");
    expect(example).toBe(renderRepositoryWorkflowExample());
    expect(example).not.toMatch(/uses: [^\s]+@v\d/);
    expect(example).not.toContain("pnpm install");
  });
});
