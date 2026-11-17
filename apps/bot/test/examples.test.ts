// The example workflows are shipped for customers to copy, so their shell
// steps are run here as GitHub runs them (bash -eo pipefail), in a scratch git
// repository, with a stand-in `lockstep` on PATH. The real CLI is exercised in
// the pull request's end-to-end proof; here only the step's own logic is.

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

type Step = { name?: string; run?: string };

function step(workflow: string, job: string, name: string): string {
  const doc = parse(readFileSync(new URL(`../examples/workflows/${workflow}`, import.meta.url), "utf8")) as { jobs: Record<string, { steps: Step[] }> };
  const found = doc.jobs[job]?.steps.find((item) => item.name === name);
  if (found?.run === undefined) throw new Error(`${workflow} has no step "${name}" in job ${job}`);
  return found.run;
}

// Writes the files a Lockstep generate would, per mode. Like the real CLI it
// copies the spec it was given into the kit as openapi.yaml.
const FAKE_LOCKSTEP = `#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == generate ]] || exit 2
spec="\${2:-openapi.yaml}"
if [[ -n "\${2:-}" && "$spec" == "$PWD"/* ]]; then echo "spec copy is inside the checkout" >&2; exit 3; fi
if [[ -n "\${FAKE_NEEDS_SIBLING:-}" && ! -f "$(dirname "$spec")/$FAKE_NEEDS_SIBLING" ]]; then echo "unresolved \$ref: $FAKE_NEEDS_SIBLING" >&2; exit 4; fi
[[ "$spec" == openapi.yaml ]] || cp "$spec" openapi.yaml
case "$FAKE_GENERATE" in
  same) ;;
  modified) echo "export const version = 2;" > client.ts ;;
  new_file) echo "export class Gadgets {}" > gadgets.ts ;;
esac
`;

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", ["-c", "user.email=ci@example.test", "-c", "user.name=ci", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

function runSdkStep(mode: "same" | "modified" | "new_file", options: { split?: boolean } = {}): { status: number | null; stdout: string; stderr: string } {
  const root = mkdtempSync(join(tmpdir(), "lockstep-sdk-example-"));
  scratch.push(root);
  const repo = join(root, "sdk");
  const bin = join(root, "bin");
  const runnerTemp = join(root, "runner-temp");
  for (const dir of [repo, bin, runnerTemp]) mkdirSync(dir, { recursive: true });

  // The SDK as committed, generated from the spec that is about to arrive.
  const spec = "openapi: 3.1.0\ninfo: { title: Acme, version: 1.0.0 }\npaths: {}\n";
  writeFileSync(join(repo, "client.ts"), "export const version = 1;\n");
  writeFileSync(join(repo, "openapi.yaml"), spec);
  git(repo, "init", "-q");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "sdk");
  // The second checkout in the job puts the spec repo here.
  mkdirSync(join(repo, ".lockstep-spec"));
  writeFileSync(join(repo, ".lockstep-spec", "openapi.yaml"), spec);
  // A split spec: the entry file pulls schemas from a sibling by relative $ref.
  if (options.split === true) writeFileSync(join(repo, ".lockstep-spec", "components.yaml"), "Widget: { type: object }\n");

  writeFileSync(join(bin, "lockstep"), FAKE_LOCKSTEP);
  chmodSync(join(bin, "lockstep"), 0o755);
  const script = step("lockstep-sdk.yml", "drift", "Is this SDK current with the spec?");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      RUNNER_TEMP: runnerTemp,
      SPEC_PATH: "openapi.yaml",
      FAKE_GENERATE: mode,
      FAKE_NEEDS_SIBLING: options.split === true ? "components.yaml" : "",
    },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("example SDK workflow", () => {
  it("passes when regenerating changes nothing", () => {
    const result = runSdkStep("same");
    expect(result.stderr).toBe("");
    expect(result).toMatchObject({ status: 0 });
    expect(result.stdout).toContain("This SDK matches the spec.");
  });

  it("fails when regenerating changes a committed file", () => {
    const result = runSdkStep("modified");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("client.ts");
  });

  it("fails when regenerating writes a file the SDK has not committed", () => {
    const result = runSdkStep("new_file");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("?? gadgets.ts");
  });

  it("keeps a split spec's sibling files, so its relative $refs resolve", () => {
    const result = runSdkStep("same", { split: true });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
});

// Records each call and checks that the base spec it is given exists, keeps
// the spec's file name, and has its sibling files next to it.
const FAKE_LOCKSTEP_DIFF = `#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == diff ]] || exit 2
echo "$*" >> "$FAKE_LOG"
[[ -f "$2" && -f "$3" ]] || { echo "missing spec" >&2; exit 3; }
[[ "$(basename "$2")" == "$(basename "$3")" ]] || { echo "base spec renamed: $2" >&2; exit 4; }
[[ -f "$(dirname "$2")/components.yaml" ]] || { echo "base spec lost its siblings" >&2; exit 5; }
`;

type PrRun = { status: number | null; stdout: string; stderr: string; calls: string[] };

// A spec repository with a split spec under spec/, a base commit on main,
// and a pull request branch whose one commit touches either the spec or an
// unrelated file. The step runs in a checkout of the pull request head.
function runPrStep(change: "spec" | "readme"): PrRun {
  const root = mkdtempSync(join(tmpdir(), "lockstep-pr-example-"));
  scratch.push(root);
  const repo = join(root, "api");
  const bin = join(root, "bin");
  const runnerTemp = join(root, "runner-temp");
  for (const dir of [join(repo, "spec"), bin, runnerTemp]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(repo, "spec", "openapi.yaml"), "openapi: 3.1.0\ninfo: { title: Acme, version: 1.0.0 }\npaths: {}\n");
  writeFileSync(join(repo, "spec", "components.yaml"), "Widget: { type: object }\n");
  writeFileSync(join(repo, "README.md"), "Acme API\n");
  git(repo, "init", "-q");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  const base = revParse(repo, "HEAD");
  git(repo, "checkout", "-qb", "feature");
  if (change === "spec") writeFileSync(join(repo, "spec", "openapi.yaml"), "openapi: 3.1.0\ninfo: { title: Acme, version: 2.0.0 }\npaths: {}\n");
  else writeFileSync(join(repo, "README.md"), "Acme API, now with a longer readme\n");
  git(repo, "commit", "-qam", "change");
  const head = revParse(repo, "HEAD");

  writeFileSync(join(bin, "lockstep"), FAKE_LOCKSTEP_DIFF);
  chmodSync(join(bin, "lockstep"), 0o755);
  const log = join(root, "calls.log");
  writeFileSync(log, "");
  const script = step("lockstep-spec-pr.yml", "impact", "What does this spec change break?");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      RUNNER_TEMP: runnerTemp,
      GITHUB_STEP_SUMMARY: join(root, "summary.md"),
      BASE: base,
      HEAD: head,
      SPEC_PATH: "spec/openapi.yaml",
      SPEC_PATHS: "spec",
      FAKE_LOG: log,
    },
  });
  const calls = readFileSync(log, "utf8").split("\n").filter((line) => line.length > 0);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls };
}

function revParse(cwd: string, ref: string): string {
  const result = spawnSync("git", ["rev-parse", ref], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

describe("example spec pull request workflow", () => {
  it("passes without running Lockstep when the pull request does not touch a spec path", () => {
    const result = runPrStep("readme");
    expect(result).toMatchObject({ status: 0, calls: [] });
    expect(result.stdout).toContain("does not change the spec (spec)");
  });

  it("diffs against the merge base's whole tree, so the base spec keeps its name and its $ref siblings", () => {
    const result = runPrStep("spec");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.calls).toHaveLength(2);
    expect(result.calls[1]).toMatch(/^diff \S+\/lockstep-base\/spec\/openapi\.yaml spec\/openapi\.yaml --observe$/);
  });
});
