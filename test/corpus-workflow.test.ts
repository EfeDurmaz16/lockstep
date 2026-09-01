import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("corpus workflow authority", () => {
  it("pins the runner and propagates frozen fetch, compile, and check evidence without a scalar floor", () => {
    const workflow = readFileSync(".github/workflows/corpus.yml", "utf8");
    expect(workflow).toContain("node-version: 26.7.0");
    expect(workflow).toContain('python-version: "3.9.18"');
    expect(workflow).toContain("path: corpus/objects");
    expect(workflow).toContain("corepack@0.34.6");
    expect(workflow).toContain('test "$(pnpm --version)" = "11.9.0"');
    expect(workflow).toContain("pnpm install --frozen-lockfile");
    expect(workflow).toContain("hashFiles('corpus/manifest.json', 'corpus/fetch-lock.json', 'corpus/policy-lock.json')");
    expect(workflow).toContain('report="$RUNNER_TEMP/lockstep-corpus/fetch.json"');
    expect(workflow).toContain('report="$RUNNER_TEMP/lockstep-corpus/compile.json"');
    expect(workflow).toContain('report="$RUNNER_TEMP/lockstep-corpus/check.json"');
    expect(workflow).toContain("path: ${{ runner.temp }}/lockstep-corpus");
    expect(readFileSync("package.json", "utf8")).toContain("node scripts/corpus-run.mjs corpus-compile");
    expect(readFileSync("package.json", "utf8")).toContain("node scripts/corpus-run.mjs corpus-check");
    expect(readFileSync("scripts/corpus-run.mjs", "utf8")).toContain("format: 2");
    expect(readFileSync("scripts/corpus-run.mjs", "utf8")).toContain('path: "scripts/corpus-run.mjs"');
    expect(readFileSync("scripts/corpus-run.mjs", "utf8")).toContain("launcherSha256");
    expect(readFileSync("scripts/corpus-run.mjs", "utf8")).toContain("ci-clean-install");
    expect(workflow).not.toContain("--min-clean");
    expect(workflow).not.toContain("baseline.json");
    expect(workflow).toContain("if: always()");
  });

  it("still prints the evidence report when the corpus step fails under the Actions default shell", () => {
    const workflow = readFileSync(".github/workflows/corpus.yml", "utf8");
    const steps = workflow
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("run: ") && line.includes("lockstep-corpus/"))
      .map((line) => line.slice("run: ".length));
    expect(steps).toHaveLength(3);

    const bin = mkdtempSync(join(tmpdir(), "corpus-workflow-"));
    const stub = join(bin, "pnpm");
    writeFileSync(stub, '#!/bin/sh\necho "EVIDENCE FOR $*"\nexit 1\n');
    chmodSync(stub, 0o755);

    for (const step of steps) {
      // The Actions default shell is `bash -e {0}`, which aborts the step at the
      // first failing command unless the failure is caught.
      const result = spawnSync("bash", ["-e", "-c", step], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, RUNNER_TEMP: bin },
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("EVIDENCE FOR");
    }
  });
});
