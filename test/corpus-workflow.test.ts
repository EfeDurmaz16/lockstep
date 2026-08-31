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
    expect(workflow).toContain("shard: [1, 2, 3, 4, 5, 6, 7, 8]");
    expect(workflow.match(/pnpm corpus:fetch --json/g)).toHaveLength(1);
    expect(workflow).toContain("name: corpus-objects");
    expect(workflow).toContain("needs: materialize");
    expect(workflow).toContain('--shard "${{ matrix.shard }}/8"');
    expect(workflow).toContain("merge-multiple: true");
    expect(workflow).toContain('pnpm corpus:aggregate --kind compile --input-dir "$RUNNER_TEMP/shards/compile"');
    expect(workflow).toContain('pnpm corpus:aggregate --kind check --input-dir "$RUNNER_TEMP/shards/check"');
    expect(workflow).toContain("steps.compile.outcome != 'success'");
    expect(readFileSync("package.json", "utf8")).toContain("node scripts/corpus-run.mjs corpus-compile");
    expect(readFileSync("package.json", "utf8")).toContain("node scripts/corpus-run.mjs corpus-check");
    expect(readFileSync("package.json", "utf8")).toContain("node scripts/corpus-run.mjs corpus-aggregate");
    expect(readFileSync("scripts/corpus-run.mjs", "utf8")).toContain("format: 2");
    expect(readFileSync("scripts/corpus-run.mjs", "utf8")).toContain('path: "scripts/corpus-run.mjs"');
    expect(readFileSync("scripts/corpus-run.mjs", "utf8")).toContain("launcherSha256");
    expect(readFileSync("scripts/corpus-run.mjs", "utf8")).toContain("ci-clean-install");
    expect(workflow).not.toContain("--min-clean");
    expect(workflow).not.toContain("baseline.json");
    expect(workflow).toContain("if: always()");
  });
});
