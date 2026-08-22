import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(".");

describe("tarball install", () => {
  it("documents every campaign lockstep.yaml knob with its default", () => {
    const config = readFileSync(resolve("docs/config.md"), "utf8");
    expect(config).toContain("`includeGenerated`");
    expect(config).toContain("| `false` |");
    expect(config).toContain("`overlay.auth`");
    expect(config).toContain("`overlay.servers`");
    expect(config).toContain("`overlay.operationIds`");
    expect(config).toContain("`overlay.refs`");
    expect(config).toContain("`redactExtraKeys`");
    expect(config).toContain("`packages.npm`");
    expect(config).toContain("`python.floor`");
    expect(config).toContain("`3.9`");
    expect(config).toContain("`generate.fullDocs`");
    expect(config).toContain("`generate.conventionalOrder`");
    expect(config).toContain("`generate.blankLineRhythm`");
    expect(config).toContain("audit --demo");
  });

  it("reaches lockstep check green from docs/install.md only", () => {
    const install = readFileSync(resolve("docs/install.md"), "utf8");
    expect(install).toContain("pnpm pack");
    expect(install).toContain("pnpm add -D /path/to/lockstep-0.1.0.tgz");
    expect(install).toContain("pnpm exec lockstep init");
    expect(install).toContain("pnpm exec lockstep check");

    const build = spawnSync("pnpm", ["build"], { cwd: ROOT, encoding: "utf8" });
    expect(build.status, build.stderr).toBe(0);

    const pack = spawnSync("pnpm", ["pack"], { cwd: ROOT, encoding: "utf8" });
    expect(pack.status, pack.stderr).toBe(0);
    const tgz = pack.stdout
      .trim()
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.endsWith(".tgz"));
    expect(tgz).toBeTruthy();
    const tarball = resolve(ROOT, tgz!);
    expect(existsSync(tarball)).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), "lockstep-tarball-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "clean-api", private: true, version: "0.0.0" }));
    try {
      const add = spawnSync("pnpm", ["add", "-D", tarball], { cwd: dir, encoding: "utf8" });
      expect(add.status, add.stderr + add.stdout).toBe(0);
      const init = spawnSync("pnpm", ["exec", "lockstep", "init"], { cwd: dir, encoding: "utf8" });
      expect(init.status, init.stderr + init.stdout).toBe(0);
      expect(existsSync(join(dir, "lockstep.yaml"))).toBe(true);
      expect(existsSync(join(dir, "openapi.yaml"))).toBe(true);
      const check = spawnSync("pnpm", ["exec", "lockstep", "check"], { cwd: dir, encoding: "utf8" });
      expect(check.status, check.stderr + check.stdout).toBe(0);
      expect(check.stdout).toMatch(/PASS|0 findings|ok/i);
    } finally {
      if (existsSync(tarball)) unlinkSync(tarball);
    }
  }, 180_000);
});
