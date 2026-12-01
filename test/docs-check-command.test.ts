import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const fixture = resolve("test/fixtures/docs-check");

function lockstep(...args: string[]) {
  return spawnSync(process.execPath, [resolve("dist/src/cli.js"), "docs-check", ...args], { cwd: fixture, encoding: "utf8", env: { ...process.env, LOCKSTEP_TOKEN: "", INIT_CWD: fixture } });
}

describe("lockstep docs-check through the compiled CLI", () => {
  beforeAll(() => {
    // The command under test is the compiled cli; a stale dist would grade old wiring.
    const build = spawnSync(process.execPath, [resolve("node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json"], { cwd: resolve("."), encoding: "utf8" });
    if (build.status !== 0) throw new Error(`tsc failed: ${build.stdout}${build.stderr}`);
  }, 120_000);

  it("exits 1 on drift and prints the JSON report", () => {
    const run = lockstep("docs", "--spec", "openapi.yaml", "--sdk", "sdk-ts", "--sdk", "py:sdk-py", "--cli", "parcel", "--cli-source", "cli", "--format", "json");
    expect(run.status).toBe(1);
    const report = JSON.parse(run.stdout) as { counts: { drift: number; ok: number } };
    // The v2 engine (PR 9): the RequestExample tabs disagree, see test/docs-fixture.test.ts for the per-row table.
    expect(report.counts).toMatchObject({ drift: 5, ok: 4 });
  });

  it("exits 2 when nothing can be checked, and on bad flags", () => {
    // One file, TS SDK only: the Node example is checked and clean, the rest is skipped.
    expect(lockstep(join("docs", "quickstart.md"), "--sdk", "sdk-ts").status).toBe(0);
    const unreadable = lockstep("docs", "--cli", "parcel", "--cli-source", "sdk-ts");
    expect([unreadable.status, unreadable.stderr]).toEqual([2, expect.stringContaining("no command declarations found")]);
    expect(lockstep(join("docs", "quickstart.md"), "--cli", "parcel", "--cli-source", "cli").status).toBe(2);
    expect(lockstep("docs").status).toBe(2);
    expect(lockstep("docs", "--spec", "openapi.yaml", "--frmat", "json").stderr).toContain("unknown flag --frmat for docs-check");
    expect(lockstep("docs", "--spec", "openapi.yaml", "--execute", "--base-url", "https://x.test").status).toBe(2);
  });
});
