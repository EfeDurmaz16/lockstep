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

function runSdkStep(mode: "same" | "modified" | "new_file"): { status: number | null; stdout: string; stderr: string } {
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

  writeFileSync(join(bin, "lockstep"), FAKE_LOCKSTEP);
  chmodSync(join(bin, "lockstep"), 0o755);
  const script = step("lockstep-sdk.yml", "drift", "Is this SDK current with the spec?");
  const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, RUNNER_TEMP: runnerTemp, SPEC_PATH: "openapi.yaml", FAKE_GENERATE: mode },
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
});
