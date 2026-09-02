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

  it("still prints the evidence report when the corpus step fails under the Actions default shell", () => {
    const workflow = readFileSync(".github/workflows/corpus.yml", "utf8");
    // Collect every `run:` body (one-line or block scalar) that invokes a corpus
    // script and redirects its JSON report: fetch, the two shard steps, and the
    // two aggregate steps.
    const lines = workflow.split("\n");
    const bodies: string[] = [];
    const indentOf = (line: string) => line.length - line.trimStart().length;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      const trimmed = line.trim();
      if (!trimmed.startsWith("run: ")) continue;
      const indent = indentOf(line);
      if (trimmed === "run: |") {
        const block: string[] = [];
        for (let next = lines[i + 1]; next !== undefined && (next.trim() === "" || indentOf(next) > indent); next = lines[i + 1]) {
          i += 1;
          block.push(next.trim());
        }
        bodies.push(block.join("\n"));
      } else {
        bodies.push(trimmed.slice("run: ".length));
      }
    }
    const steps = bodies
      .filter((body) => body.includes("pnpm corpus:"))
      .map((body) => body.replaceAll("${{ matrix.shard }}", "1"));
    expect(steps).toHaveLength(5);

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
