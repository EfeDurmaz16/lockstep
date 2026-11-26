import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { leadStartCommand } from "../src/product.js";
import { registryCheck, runReleaseDryRun, type ReleaseCommandResult, type ReleaseRunner } from "../src/release-dry-run.js";
import { REQUIRED_PACKED_FILES } from "../src/release-package.js";

/** A minimal checkout: this repo's package.json and the files it names. */
function fixtureRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "lockstep-release-fixture-"));
  const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { version: string; files: string[]; dependencies: Record<string, string> };
  pkg.dependencies = {};
  writeFileSync(join(root, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
  for (const entry of pkg.files) {
    const path = join(root, entry);
    if (/\.[a-z]+$/i.test(entry) || entry === "LICENSE") {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, entry === "LICENSE" ? "MIT License\n" : entry.endsWith(".mjs") ? "#!/usr/bin/env node\n" : "x\n");
    } else {
      mkdirSync(path, { recursive: true });
    }
  }
  mkdirSync(join(root, "dist/src"), { recursive: true });
  writeFileSync(join(root, "dist/src/cli.js"), "");
  const lead = leadStartCommand(pkg.version);
  writeFileSync(join(root, "docs/install.md"), `# Install\n\n\`\`\`bash\n${lead}\n\`\`\`\n`);
  writeFileSync(join(root, "README.md"), `# Lockstep\n\n## Install\n\n\`\`\`bash\n${lead}\n\`\`\`\n`);
  writeFileSync(join(root, "CHANGELOG.md"), `# Changelog\n\n## [${pkg.version}]\n`);
  return root;
}

interface Call {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

function fakeRunner(overrides: (call: Call) => ReleaseCommandResult | undefined = () => undefined): { runner: ReleaseRunner; calls: Call[] } {
  const calls: Call[] = [];
  const runner: ReleaseRunner = (command, args, options) => {
    const call = { command, args, cwd: options.cwd, env: options.env };
    calls.push(call);
    const override = overrides(call);
    if (override) return override;
    if (command === "npm" && args[0] === "--version") return { status: 0, stdout: "12.2.1\n", stderr: "" };
    if (command === "npm" && args[0] === "pack") {
      const files = [...REQUIRED_PACKED_FILES].map((path) => ({ path }));
      return { status: 0, stdout: JSON.stringify({ lockstep: { filename: "lockstep-0.2.0.tgz", files, size: 600_000, unpackedSize: 2_500_000 } }), stderr: "" };
    }
    if (command === "npx") return { status: 0, stdout: args[4] === "check" ? "lockstep check: PASS\n" : "ok\n", stderr: "" };
    if (command === "npm" && args[0] === "view") return { status: 1, stdout: "", stderr: "npm error code E404\nnpm error 404 Not Found" };
    if (command === "npm" && args[0] === "publish") return { status: 0, stdout: "", stderr: "npm notice" };
    return { status: 1, stdout: "", stderr: `unexpected ${command} ${args.join(" ")}` };
  };
  return { runner, calls };
}

const saved = process.env.NPM_TOKEN;
afterEach(() => {
  if (saved === undefined) delete process.env.NPM_TOKEN;
  else process.env.NPM_TOKEN = saved;
});

describe("release dry run", () => {
  it("proves the package end to end and uploads nothing", () => {
    const { runner, calls } = fakeRunner();
    const report = runReleaseDryRun({ root: fixtureRoot(), runner, nodeVersion: "v22.23.2" });
    expect(report.ok, JSON.stringify(report.checks, null, 2)).toBe(true);
    const publish = calls.find((call) => call.args[0] === "publish");
    expect(publish?.args).toContain("--dry-run");
    expect(publish?.args.slice(publish.args.indexOf("--tag"), publish.args.indexOf("--tag") + 2)).toEqual(["--tag", "next"]);
    expect(report.timings.map((row) => row.step)).toEqual(["pack", "npx init", "npx generate", "npx check", "npm publish --dry-run"]);
  });

  it("packs into its own temp dir, never the checkout", () => {
    const { runner, calls } = fakeRunner();
    const root = fixtureRoot();
    const report = runReleaseDryRun({ root, runner, nodeVersion: "v22.23.2" });
    const pack = calls.find((call) => call.args[0] === "pack")!;
    const destination = pack.args[pack.args.indexOf("--pack-destination") + 1]!;
    expect(destination.startsWith(report.workDir)).toBe(true);
    expect(destination.startsWith(root)).toBe(false);
  });

  it("starts from the tarball in a clean dir with an empty npm cache", () => {
    const { runner, calls } = fakeRunner();
    const report = runReleaseDryRun({ root: fixtureRoot(), runner, nodeVersion: "v22.23.2" });
    const starts = calls.filter((call) => call.command === "npx");
    expect(starts.map((call) => call.args.slice(4))).toEqual([["init"], ["generate"], ["check", "--allow-stub"]]);
    for (const call of starts) {
      expect(call.args.slice(0, 4)).toEqual(["--yes", "--package", join(report.workDir, "pack", "lockstep-0.2.0.tgz"), "lockstep"]);
      expect(call.cwd).toBe(join(report.workDir, "app"));
      expect(call.env.npm_config_cache).toBe(join(report.workDir, "npm-cache"));
    }
  });

  it("checks a real spec without --allow-stub", () => {
    const { runner, calls } = fakeRunner();
    const spec = join(mkdtempSync(join(tmpdir(), "lockstep-dry-run-spec-")), "openapi.yaml");
    writeFileSync(spec, "openapi: 3.0.3\ninfo: { title: t, version: '1' }\npaths: {}\n");
    runReleaseDryRun({ root: fixtureRoot(), runner, nodeVersion: "v22.23.2", spec });
    expect(calls.filter((call) => call.command === "npx").map((call) => call.args.slice(4))).toEqual([["init"], ["generate"], ["check"]]);
  });

  it("keeps npm tokens out of every subprocess", () => {
    process.env.NPM_TOKEN = "npm_should_never_be_seen";
    const { runner, calls } = fakeRunner();
    runReleaseDryRun({ root: fixtureRoot(), runner, nodeVersion: "v22.23.2" });
    expect(calls.length).toBeGreaterThan(3);
    expect(calls.filter((call) => call.env.NPM_TOKEN !== undefined)).toEqual([]);
  });

  it("fails when check exits 0 without saying PASS", () => {
    const { runner } = fakeRunner((call) => (call.command === "npx" && call.args[4] === "check" ? { status: 0, stdout: "0 scenarios\n", stderr: "" } : undefined));
    const report = runReleaseDryRun({ root: fixtureRoot(), runner, nodeVersion: "v22.23.2" });
    expect(report.ok).toBe(false);
    expect(report.checks.find((row) => row.id === "start.npx")?.status).toBe("failed");
  });

  it("stops at the first failed start step and never reaches publish", () => {
    const { runner, calls } = fakeRunner((call) => (call.command === "npx" && call.args[4] === "generate" ? { status: 1, stdout: "", stderr: "boom" } : undefined));
    const report = runReleaseDryRun({ root: fixtureRoot(), runner, nodeVersion: "v22.23.2" });
    expect(report.ok).toBe(false);
    expect(calls.some((call) => call.args[4] === "check")).toBe(false);
    expect(calls.some((call) => call.args[0] === "publish")).toBe(false);
  });

  it("refuses Node older than 22 before running anything else", () => {
    const { runner, calls } = fakeRunner();
    const report = runReleaseDryRun({ root: fixtureRoot(), runner, nodeVersion: "v20.19.0" });
    expect(report.ok).toBe(false);
    expect(report.checks[0]?.detail).toContain("Node 22 or newer; found 20.19.0");
    expect(calls.map((call) => call.args[0])).toEqual(["--version"]);
  });

  it("names a --spec that does not exist as a prerequisite instead of crashing after the pack", () => {
    const { runner, calls } = fakeRunner();
    const spec = join(tmpdir(), "lockstep-no-such-dir", "openapi.yaml");
    const report = runReleaseDryRun({ root: fixtureRoot(), runner, nodeVersion: "v22.23.2", spec });
    expect(report.ok).toBe(false);
    expect(report.checks[0]).toMatchObject({ id: "prerequisites", status: "failed" });
    expect(report.checks[0]?.detail).toContain(`--spec ${spec} does not exist`);
    expect(calls.map((call) => call.args[0])).toEqual(["--version"]);
  });

  it("exits 2 from the script on a --spec that does not exist, before it packs anything", () => {
    const result = spawnSync(process.execPath, ["scripts/release.mjs", "--spec", "/nonexistent/openapi.yaml"], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toBe("--spec /nonexistent/openapi.yaml does not exist\n");
  });

  it("refuses a tarball that leaks test files", () => {
    const { runner, calls } = fakeRunner((call) => (call.args[0] === "pack"
      ? { status: 0, stdout: JSON.stringify([{ filename: "lockstep-0.2.0.tgz", files: [...REQUIRED_PACKED_FILES, "test/install.test.ts"].map((path) => ({ path })) }]), stderr: "" }
      : undefined));
    const report = runReleaseDryRun({ root: fixtureRoot(), runner, nodeVersion: "v22.23.2" });
    expect(report.checks.find((row) => row.id === "tarball.contents")?.detail).toBe("must not ship test/install.test.ts");
    expect(calls.some((call) => call.command === "npx")).toBe(false);
  });
});

describe("registry name", () => {
  it("claims a name the registry has never seen", () => {
    expect(registryCheck("lockstep", "0.2.0", { status: 1, stdout: "", stderr: "npm error code E404" }).status).toBe("ok");
  });

  it("warns, without emails, when another account owns the name (npm 12 array shape)", () => {
    const stdout = JSON.stringify([{ versions: ["0.3.0", "0.4.0"], maintainers: ["someone <someone@example.com>"], "time.modified": "2022-06-19T13:27:14.737Z", "dist-tags": { latest: "0.4.0" } }]);
    const row = registryCheck("lockstep", "0.2.0", { status: 0, stdout, stderr: "" });
    expect(row.status).toBe("warn");
    expect(row.detail).toContain("latest 0.4.0, maintainers someone, modified 2022-06-19");
    expect(row.detail).not.toContain("@example.com");
  });

  it("fails a version that is already published", () => {
    const stdout = JSON.stringify({ versions: ["0.2.0"], maintainers: [], "dist-tags": { latest: "0.2.0" } });
    expect(registryCheck("lockstep", "0.2.0", { status: 0, stdout, stderr: "" }).status).toBe("failed");
  });

  it("warns instead of guessing when the registry is unreachable", () => {
    const row = registryCheck("lockstep", "0.2.0", { status: 1, stdout: "", stderr: "npm error code ENOTFOUND" });
    expect(row.status).toBe("warn");
    expect(row.detail).toContain("not checked");
  });
});
