import { readFileSync } from "node:fs";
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
});
