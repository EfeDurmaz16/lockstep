// lastCommitDate runs `git log -1` through the runtime's spawner (src/runtime/spawn.ts), never execFileSync.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { lastCommitDate } from "../src/routes/extract.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import type { Spawner } from "../src/runtime/spawn.js";

const dirs: string[] = [];
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-commit-"));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("lastCommitDate", () => {
  it("reads the committer date of a git checkout through the spawner", async () => {
    const dir = fresh();
    const date = "2026-01-02T03:04:05+00:00";
    const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };
    execFileSync("git", ["init", "-q", dir], { env });
    writeFileSync(join(dir, "a.txt"), "a\n");
    execFileSync("git", ["-C", dir, "add", "a.txt"], { env });
    execFileSync("git", ["-C", dir, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "a"], { env });
    const runtime = createRuntimeContext({ processEnv: { PATH: process.env.PATH } });
    const calls: string[][] = [];
    const spawn: Spawner = { which: runtime.spawn.which, run: (command, args, options) => (calls.push([command, ...args]), runtime.spawn.run(command, args, options)) };
    expect(await lastCommitDate(dir, spawn)).toBe("2026-01-02T03:04:05Z");
    expect(calls).toEqual([["git", "-C", dir, "log", "-1", "--format=%cI"]]);
  });

  it("leaves the date out for a folder that is not a checkout, or when git cannot run", async () => {
    const dir = fresh();
    expect(await lastCommitDate(dir)).toBeUndefined();
    const failing: Spawner = { which: () => undefined, run: () => Promise.reject(new Error("git was not found")) };
    execFileSync("git", ["init", "-q", dir]);
    expect(await lastCommitDate(dir, failing)).toBeUndefined();
  });
});
