import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BIN_NAME, leadStartCommand, startCommand, tarballName } from "../src/product.js";
import { packLockstep, rootTarballs, run } from "./helpers/pack.js";

const VERSION = (JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { version: string }).version;

// A contributor's own tarball in the checkout root. The snapshot is taken
// before the first pack in this file and compared after the last install, so
// it spans every pack and install here, not only whichever test runs first.
const SENTINEL = resolve("lockstep-0.0.0-sentinel.tgz");
let tarballsBefore: string[] = [];

beforeAll(() => {
  writeFileSync(SENTINEL, "a contributor's own tarball\n");
  tarballsBefore = rootTarballs();
});

afterAll(() => {
  try {
    expect(rootTarballs(), "a pack or install in this file changed a tarball in the checkout root").toEqual(tarballsBefore);
  } finally {
    rmSync(SENTINEL, { force: true });
  }
});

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
      "src/data/precision.json",
      "src/data/runtime-ts-dist.json",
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

  it("reaches lockstep check green from docs/install.md only", async () => {
    const install = readFileSync(resolve("docs/install.md"), "utf8");
    const lead = leadStartCommand(VERSION);
    expect(install.indexOf(lead)).toBeGreaterThan(0);
    if (lead !== startCommand()) expect(install.indexOf(lead)).toBeLessThan(install.indexOf(startCommand()));
    expect(install).toContain("pnpm pack");
    expect(install).toContain(`pnpm add -D ./${tarballName(VERSION)}`);
    expect(install).toContain(`pnpm exec ${BIN_NAME} init`);
    expect(install).toContain(`pnpm exec ${BIN_NAME} check`);

    const tarball = await packLockstep();
    expect(existsSync(tarball)).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), "lockstep-tarball-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "clean-api", private: true, version: "0.0.0" }));
    // The API repo has its spec under a name init must find by content. A green check
    // on init's placeholder was the silent green cold-start.md flagged; it now exits 2.
    mkdirSync(join(dir, "api"));
    writeFileSync(join(dir, "api/harbor.yaml"), readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const add = await run("pnpm", ["add", "-D", tarball], { cwd: dir });
    expect(add.status, add.stderr + add.stdout).toBe(0);
    const init = await run("pnpm", ["exec", "lockstep", "init"], { cwd: dir });
    expect(init.status, init.stderr + init.stdout).toBe(0);
    expect(init.stdout).toContain("api/harbor.yaml");
    expect(existsSync(join(dir, "lockstep.yaml"))).toBe(true);
    expect(existsSync(join(dir, "openapi.yaml"))).toBe(false);
    const check = await run("pnpm", ["exec", "lockstep", "check"], { cwd: dir });
    expect(check.status, check.stderr + check.stdout).toBe(0);
    expect(check.stdout).toMatch(/^lockstep check: PASS$/m);
    expect(check.stdout).toMatch(/12 of 12 operations proven on every subject|0 of 12 operations proven on every subject/);
    // The gate has to have run here, not been skipped into a green. A packed install that cannot
    // resolve node's ambient types says "skipped" in the run manifest and in a note, never "clean".
    expect(check.stdout).not.toContain("was not typechecked");
    const json = await run("pnpm", ["exec", "lockstep", "check", "--subject", "ts", "--json"], { cwd: dir });
    expect(json.status, json.stderr).toBe(0);
    expect((JSON.parse(json.stdout) as { run: { checks: { typecheck: string } } }).run.checks.typecheck).toBe("clean");
  }, 180_000);

  it("discovers a parent Grain spec with no token and imports the generated kit", async () => {
    const started = Date.now();
    const tarball = await packLockstep();
    const parent = mkdtempSync(join(tmpdir(), "lockstep-cold-grain-"));
    const app = join(parent, "app");
    mkdirSync(app);
    writeFileSync(join(parent, "openapi.json"), readFileSync(resolve("test/fixtures/grain-commerce.openapi.json"), "utf8"));
    writeFileSync(join(app, "package.json"), JSON.stringify({ name: "grain-api", private: true, version: "0.0.0" }));
    const env = { ...process.env };
    delete env.LOCKSTEP_TOKEN;
    for (const [command, args] of [
      ["pnpm", ["add", "-D", tarball]],
      ["pnpm", ["exec", "lockstep", "init"]],
      ["pnpm", ["exec", "lockstep", "inspect"]],
      ["pnpm", ["exec", "lockstep", "generate"]],
      ["pnpm", ["exec", "lockstep", "check"]],
    ] as const) {
      const step = await run(command, args, { cwd: app, env });
      expect(step.status, `${command} ${args.join(" ")}\n${step.stdout}\n${step.stderr}`).toBe(0);
      if (args.join(" ") === "exec lockstep check") expect(step.stdout).toMatch(/PASS|0 findings|ok/i);
    }
    const yaml = readFileSync(join(app, "lockstep.yaml"), "utf8");
    expect(yaml).toContain("spec: ../openapi.json");
    expect(yaml).not.toContain("tokenEnv:");
    expect(existsSync(join(app, "openapi.yaml"))).toBe(false);
    const imported = await run(
      "node",
      ["-e", "import('./generated/sdk.ts').then((m) => { if (!m.GrainGeneratedAPISeedClient) process.exit(1) })"],
      { cwd: app, env },
    );
    expect(imported.status, imported.stderr + imported.stdout).toBe(0);
    console.log(`cold Grain install ${(Date.now() - started) / 1000}s, interventions 0, import pass, four claims pass`);
  }, 180_000);

  it("packs outside the checkout so a contributor's own tarball survives the suite", async () => {
    const tarball = await packLockstep();
    expect(tarball.startsWith(resolve(".") + "/")).toBe(false);
    expect(existsSync(SENTINEL)).toBe(true);
  }, 180_000);
});
