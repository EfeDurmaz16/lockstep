import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadAuditConfig } from "../src/audit.js";
import { renderAuditProjectCi } from "../src/regression.js";
import { renderRepositoryWorkflowExample } from "../src/ci-workflow.js";

describe("ci leftover workflow", () => {
  it("allows the esbuild install script under pnpm 11", () => {
    const workspace = readFileSync(resolve("pnpm-workspace.yaml"), "utf8");
    expect(workspace).toContain("allowBuilds:\n  esbuild: true");
    expect(workspace).not.toContain("onlyBuiltDependencies:");
  });

  it("matches the recorded Harbor fail/pass proof", () => {
    const yml = readFileSync(resolve("experiments/ci/lockstep.yml"), "utf8");
    expect(yml).toBe(renderAuditProjectCi(loadAuditConfig(resolve("examples/harbor/lockstep.yaml"))));
    // The leftover installs Lockstep through the pinned action, then checks.
    expect(yml).toMatch(/uses: EfeDurmaz16\/lockstep@[0-9a-f]{40} # lockstep-action/);
    expect(yml).toContain('check: "true"');
    expect(yml).toContain("lockstep audit");
    expect(yml).not.toContain("pnpm lockstep");
    expect(yml).not.toContain("pnpm build");
    const lie = readFileSync(resolve("experiments/ci/lie.txt"), "utf8");
    const pass = readFileSync(resolve("experiments/ci/pass.txt"), "utf8");
    expect(lie).toContain("exit 1");
    expect(lie).toMatch(/email: expected string, observed null/);
    expect(pass).toContain("0 findings");
    expect(pass).toContain("exit 0");
  });

  it("ships the API-repository example from the same renderer", () => {
    // The copy-paste example used to be a hand-written file with unpinned actions.
    const example = readFileSync(resolve("examples/github/lockstep.yml"), "utf8");
    expect(example).toBe(renderRepositoryWorkflowExample());
    expect(example).not.toMatch(/uses: [^\s]+@v\d/);
    expect(example).not.toContain("pnpm install");
  });
});
