import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * action/install.sh is the step every rendered workflow depends on. The
 * runner tests use this built checkout as the action, so they never take the
 * two other branches: a fresh source checkout (what GitHub downloads for
 * `uses: owner/lockstep@sha`) and the tarball input. These tests run both
 * under `env -i` with only node on PATH.
 */

const ROOT = resolve(".");
const INSTALL = join(ROOT, "action/install.sh");
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

interface Install {
  code: number;
  output: string;
  path: string;
  temp: string;
}

function install(actionPath: string, env: Record<string, string> = {}, cwd = ROOT): Promise<Install> {
  const temp = scratch("lockstep-install-");
  const bin = join(temp, "node-bin");
  mkdirSync(bin);
  for (const tool of ["node", "npm", "npx"]) {
    const source = join(dirname(process.execPath), tool);
    if (existsSync(source)) symlinkSync(realpathSync(source), join(bin, tool));
  }
  const githubPath = join(temp, "github_path");
  writeFileSync(githubPath, "");
  const vars: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: join(temp, "home"),
    RUNNER_TEMP: temp,
    GITHUB_PATH: githubPath,
    LOCKSTEP_ACTION_PATH: actionPath,
    ...env,
  };
  mkdirSync(vars.HOME!);
  return new Promise((resolvePromise) => {
    const child = spawn("/usr/bin/env", ["-i", ...Object.entries(vars).map(([key, value]) => `${key}=${value}`), "bash", INSTALL], { cwd });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolvePromise({ code: code ?? 1, output, path: readFileSync(githubPath, "utf8"), temp }));
  });
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

describe("action/install.sh tarball input", () => {
  it("refuses a URL that is not https", async () => {
    const result = await install(ROOT, { LOCKSTEP_TARBALL: "http://example.invalid/lockstep.tgz", LOCKSTEP_TARBALL_SHA256: "a".repeat(64) });
    expect(result.code).toBe(1);
    expect(result.output).toContain("::error title=Lockstep install::tarball must be a workspace path or an https URL");
    expect(result.path).toBe("");
  });

  it("refuses an https URL without its SHA-256", async () => {
    const result = await install(ROOT, { LOCKSTEP_TARBALL: "https://example.invalid/lockstep.tgz" });
    expect(result.code).toBe(1);
    expect(result.output).toContain("tarball-sha256 is required when tarball is a URL");
  });

  it("refuses a SHA-256 that is not 64 lowercase hex characters", async () => {
    const result = await install(ROOT, { LOCKSTEP_TARBALL: "lockstep.tgz", LOCKSTEP_TARBALL_SHA256: "ABC" });
    expect(result.code).toBe(1);
    expect(result.output).toContain("tarball-sha256 must be 64 lowercase hex characters");
  });

  it("refuses a workspace tarball whose SHA-256 does not match, before installing it", async () => {
    const workspace = scratch("lockstep-install-ws-");
    writeFileSync(join(workspace, "lockstep.tgz"), "not the tarball you pinned\n");
    const result = await install(ROOT, { LOCKSTEP_TARBALL: "lockstep.tgz", LOCKSTEP_TARBALL_SHA256: "0".repeat(64) }, workspace);
    expect(result.code).toBe(1);
    expect(result.output).toContain(`tarball SHA-256 is ${sha256(join(workspace, "lockstep.tgz"))}, expected ${"0".repeat(64)}`);
    expect(result.path).toBe("");
  });

  it("refuses a tarball that does not hold the lockstep package", async () => {
    const workspace = scratch("lockstep-install-other-");
    const pkg = join(workspace, "other");
    mkdirSync(pkg);
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "not-lockstep", version: "1.0.0" }));
    const packed = spawnSync("npm", ["pack", "--ignore-scripts", "--pack-destination", workspace], { cwd: pkg, encoding: "utf8" });
    expect(packed.status, packed.stderr).toBe(0);
    const tarball = join(workspace, "not-lockstep-1.0.0.tgz");
    const result = await install(ROOT, { LOCKSTEP_TARBALL: "not-lockstep-1.0.0.tgz", LOCKSTEP_TARBALL_SHA256: sha256(tarball) }, workspace);
    expect(result.code).toBe(1);
    expect(result.output).toContain("the tarball did not install a lockstep package");
  }, 120_000);

  it("rejects a gate input that is not exactly true or false", async () => {
    const result = await install(ROOT, { LOCKSTEP_INPUT_VERIFY: "1" });
    expect(result.code).toBe(1);
    expect(result.output).toContain("input verify must be exactly true or false, got '1'");
  });
});

describe("action/install.sh from a fresh source checkout", () => {
  it("installs and runs Lockstep from `git archive HEAD`, the tree GitHub downloads for a pinned action", async () => {
    const tree = scratch("lockstep-install-src-");
    const archive = spawnSync("git", ["archive", "--format=tar", "HEAD"], { cwd: ROOT, maxBuffer: 1 << 30 });
    expect(archive.status, String(archive.stderr)).toBe(0);
    const untar = spawnSync("tar", ["-x", "-C", tree], { input: archive.stdout });
    expect(untar.status, String(untar.stderr)).toBe(0);
    expect(existsSync(join(tree, "dist"))).toBe(false);
    const result = await install(tree);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toMatch(/Installed Lockstep \d+\.\d+\.\d+ from the action checkout/);
    const bin = result.path.trim();
    expect(bin).toBe(join(result.temp, "lockstep-cli/bin"));
    const help = spawnSync(join(bin, "lockstep"), ["help"], { encoding: "utf8", env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` } });
    expect(help.status, help.stderr).toBe(0);
  }, 300_000);
});
