// F1: --record wrote a baseline from a dirty tree, from a --lockstep build that is not HEAD, with
// unresolved subjects, and with journeys, facts or perf turned off. Each is refused now.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordRefusal } from "../core/record.js";
import type { RunResult } from "../core/runner.js";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function repo(): string {
  root = mkdtempSync(join(tmpdir(), "bench-record-"));
  const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "bench@example.com");
  git("config", "user.name", "bench");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "dist", "src"), { recursive: true });
  writeFileSync(join(root, "src", "cli.ts"), "export {};\n");
  writeFileSync(join(root, "dist", "src", "cli.js"), "export {};\n");
  writeFileSync(join(root, "bench.txt"), "x\n");
  writeFileSync(join(root, ".gitignore"), "dist/\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return root;
}

const result = (overrides: Partial<RunResult> = {}): RunResult =>
  ({ tier: "merge", plan: { facts: true, journeys: true, perf: true }, unresolved: [], ...overrides }) as RunResult;

describe("record refusals", () => {
  it("accepts a clean tree, the repo's own fresh build, a full plan and every subject", () => {
    const dir = repo();
    expect(recordRefusal(result(), { repoRoot: dir, lockstepCli: join(dir, "dist", "src", "cli.js") }, false)).toBeUndefined();
  });

  it("refuses each way a baseline could misstate what was judged", () => {
    const dir = repo();
    const env = { repoRoot: dir, lockstepCli: join(dir, "dist", "src", "cli.js") };
    expect(recordRefusal(result({ tier: "stage" }), env, false)).toMatch(/merge and nightly/);
    expect(recordRefusal(result({ plan: { areas: ["ts-sdk"], facts: true, journeys: true, perf: true } }), env, false)).toMatch(/full plan/);
    expect(recordRefusal(result({ plan: { facts: true, journeys: false, perf: true } }), env, false)).toMatch(/journeys/);
    expect(recordRefusal(result(), env, true)).toMatch(/--lockstep/);
    expect(recordRefusal(result(), { ...env, lockstepCli: "/elsewhere/dist/src/cli.js" }, false)).toMatch(/own build/);
    expect(recordRefusal(result({ unresolved: [{ spec: "resend", reason: "not fetched" }] }), env, false)).toMatch(/every subject/);
    writeFileSync(join(dir, "bench.txt"), "changed\n");
    expect(recordRefusal(result(), env, false)).toMatch(/clean tree/);
    writeFileSync(join(dir, "bench.txt"), "x\n");
    // A source newer than its build output.
    const later = new Date(Date.now() + 60_000);
    utimesSync(join(dir, "src", "cli.ts"), later, later);
    expect(recordRefusal(result(), env, false)).toMatch(/fresh build/);
  });
});
