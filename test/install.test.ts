import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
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

  it("ships the linked consumer docs and leads with the tarball install", () => {
    const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { files: string[] };
    for (const path of [
      "docs/getting-started.md",
      "docs/install.md",
      "docs/config.md",
      "docs/generate.md",
      "docs/verification.md",
      "docs/cli.md",
      "docs/ci.md",
      "docs/security.md",
      "docs/limitations.md",
      "docs/change-impact.md",
    ]) {
      expect(pkg.files).toContain(path);
    }
    const readme = readFileSync(resolve("README.md"), "utf8");
    const gettingStarted = readFileSync(resolve("docs/getting-started.md"), "utf8");
    expect(readme.indexOf("pnpm add -D")).toBeGreaterThan(0);
    expect(readme.indexOf("pnpm add -D")).toBeLessThan(readme.indexOf("pnpm install"));
    expect(gettingStarted.indexOf("pnpm add -D")).toBeGreaterThan(0);
    expect(gettingStarted.indexOf("pnpm add -D")).toBeLessThan(gettingStarted.indexOf("pnpm install"));
  });

  it("reaches lockstep check green from docs/install.md only", () => {
    const install = readFileSync(resolve("docs/install.md"), "utf8");
    expect(install).toContain("pnpm pack");
    expect(install).toContain("pnpm add -D /path/to/lockstep-0.2.0.tgz");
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
    // The API repo has its spec under a name init must find by content. A green check
    // on init's placeholder was the silent green cold-start.md flagged; it now exits 2.
    mkdirSync(join(dir, "api"));
    writeFileSync(join(dir, "api/harbor.yaml"), readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    try {
      const add = spawnSync("pnpm", ["add", "-D", tarball], { cwd: dir, encoding: "utf8" });
      expect(add.status, add.stderr + add.stdout).toBe(0);
      const init = spawnSync("pnpm", ["exec", "lockstep", "init"], { cwd: dir, encoding: "utf8" });
      expect(init.status, init.stderr + init.stdout).toBe(0);
      expect(init.stdout).toContain("api/harbor.yaml");
      expect(existsSync(join(dir, "lockstep.yaml"))).toBe(true);
      expect(existsSync(join(dir, "openapi.yaml"))).toBe(false);
      const check = spawnSync("pnpm", ["exec", "lockstep", "check"], { cwd: dir, encoding: "utf8" });
      expect(check.status, check.stderr + check.stdout).toBe(0);
      expect(check.stdout).toMatch(/PASS|0 findings|ok/i);
      // The gate has to have run here, not been skipped into a green. A packed install
      // that cannot resolve node's ambient types reports a red claim 2, never a quiet pass.
      expect(check.stdout, check.stdout).toContain("strict typecheck clean");
    } finally {
      if (existsSync(tarball)) unlinkSync(tarball);
    }
  }, 180_000);

  it("discovers a parent Grain spec with no token and imports the generated kit", () => {
    const started = Date.now();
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
    const parent = mkdtempSync(join(tmpdir(), "lockstep-cold-grain-"));
    const app = join(parent, "app");
    mkdirSync(app);
    writeFileSync(join(parent, "openapi.json"), readFileSync(resolve("test/fixtures/grain-commerce.openapi.json"), "utf8"));
    writeFileSync(join(app, "package.json"), JSON.stringify({ name: "grain-api", private: true, version: "0.0.0" }));
    const env = { ...process.env };
    delete env.LOCKSTEP_TOKEN;
    try {
      for (const [command, args] of [
        ["pnpm", ["add", "-D", tarball]],
        ["pnpm", ["exec", "lockstep", "init"]],
        ["pnpm", ["exec", "lockstep", "inspect"]],
        ["pnpm", ["exec", "lockstep", "generate"]],
        ["pnpm", ["exec", "lockstep", "check"]],
      ] as const) {
        const run = spawnSync(command, args, { cwd: app, env, encoding: "utf8" });
        expect(run.status, `${command} ${args.join(" ")}\n${run.stdout}\n${run.stderr}`).toBe(0);
        if (args.join(" ") === "exec lockstep check") expect(run.stdout).toMatch(/PASS|0 findings|ok/i);
      }
      const yaml = readFileSync(join(app, "lockstep.yaml"), "utf8");
      expect(yaml).toContain("spec: ../openapi.json");
      expect(yaml).not.toContain("tokenEnv:");
      expect(existsSync(join(app, "openapi.yaml"))).toBe(false);
      const imported = spawnSync(
        "node",
        ["-e", "import('./generated/sdk.ts').then((m) => { if (!m.GrainGeneratedAPISeedClient) process.exit(1) })"],
        { cwd: app, env, encoding: "utf8" },
      );
      expect(imported.status, imported.stderr + imported.stdout).toBe(0);
      console.log(`cold Grain install ${(Date.now() - started) / 1000}s, interventions 0, import pass, four claims pass`);
    } finally {
      if (existsSync(tarball)) unlinkSync(tarball);
    }
  }, 180_000);
});
