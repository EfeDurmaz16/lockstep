// lockstep doctor and the shared tool lines (src/doctor): real programs on a real PATH, no stubs of spawn.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { formatDoctor, runDoctor } from "../src/doctor/checks.js";
import { findTools, missingToolLines, need, publishNeeds, toolLine } from "../src/doctor/toolchain.js";
import { inputsFingerprint } from "../src/kit/inputs.js";
import { createRuntimeContext } from "../src/runtime/context.js";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A bin dir with node, npm and the system basics, and optionally a python3 that runs but has no build or twine. */
function binDir(options: { python: "none" | "no-modules" | "host" }): string {
  const bin = join(scratch("lockstep-doctor-bin-"), "bin");
  mkdirSync(bin);
  for (const name of ["node", "npm", "npx"]) {
    const source = join(dirname(process.execPath), name);
    if (existsSync(source)) symlinkSync(source, join(bin, name));
  }
  for (const name of ["git", "sh", "env"]) {
    for (const dir of ["/usr/bin", "/bin"]) if (existsSync(join(dir, name)) && !existsSync(join(bin, name))) symlinkSync(join(dir, name), join(bin, name));
  }
  const real = ["/usr/bin/python3", "/usr/local/bin/python3", "/opt/homebrew/bin/python3"].find((path) => existsSync(path));
  if (options.python === "host" && real) symlinkSync(real, join(bin, "python3"));
  if (options.python === "no-modules" && real) {
    writeFileSync(join(bin, "python3"), `#!/bin/sh\nfor arg in "$@"; do case "$arg" in *build*|*twine*) echo "No module named build" >&2; exit 1;; esac; done\nexec ${real} "$@"\n`);
    chmodSync(join(bin, "python3"), 0o755);
  }
  return bin;
}

function runtimeWith(bin: string, cwd = scratch("lockstep-doctor-cwd-")) {
  return createRuntimeContext({ cwd, processEnv: { PATH: bin, HOME: cwd }, cacheDir: join(cwd, "cache") });
}

describe("findTools and missingToolLines", () => {
  it("names a missing interpreter once, with its install command, and not the modules asked through it", async () => {
    const runtime = runtimeWith(binDir({ python: "none" }));
    const needs = publishNeeds({ npm: true, pypi: true });
    const found = await findTools(runtime, needs);
    expect(found.find((row) => row.tool === "npm")).toMatchObject({ ok: true });
    const lines = missingToolLines(found, needs);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^python3 \(3\.9 or newer\) is needed to .+\. Install it with: (brew|sudo apt-get|winget) install /);
  });

  it("names each missing Python module with a pip install line when python3 runs", async () => {
    const runtime = runtimeWith(binDir({ python: "no-modules" }));
    const needs = publishNeeds({ npm: true, pypi: true });
    const lines = missingToolLines(await findTools(runtime, needs), needs);
    expect(lines.some((line) => /build module is needed .* Install it with: python3 -m pip install build==/.test(line))).toBe(true);
    expect(lines.some((line) => /^twine is needed .* Install it with: python3 -m pip install twine$/.test(line))).toBe(true);
    expect(lines.every((line) => !line.startsWith("python3 "))).toBe(true);
  });

  it("does not ask for twine when PyPI is not a target", () => {
    expect(publishNeeds({ npm: true, pypi: false }).map((row) => row.tool)).not.toContain("twine");
  });

  it("reports a version below the minimum with what it found", () => {
    const item = need("node", "run Lockstep", "99.0");
    expect(toolLine(item, { tool: "node", path: "/x/node", version: "22.1.0", ok: false })).toMatch(/^node \(99\.0 or newer, found 22\.1\.0\) is needed to run Lockstep\. Install it with: /);
  });
});

describe("runDoctor", () => {
  it("is ready on this machine's tools and has no failing check", async () => {
    const runtime = createRuntimeContext({ cwd: scratch("lockstep-doctor-ok-"), processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: scratch("lockstep-doctor-cache-") });
    const report = await runDoctor(runtime, { cwd: runtime.cwd });
    const failing = report.checks.filter((check) => check.status === "fail");
    // The CI image and the founder's machine have node, npm, git, python3 and uv.
    expect(failing.map((check) => check.detail)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.schema).toBe("lockstep.doctor/1");
    expect(formatDoctor(report)).toMatch(/\nready/);
  });

  it("fails on a broken machine and names the missing tool with its install line", async () => {
    const runtime = runtimeWith(binDir({ python: "none" }));
    const report = await runDoctor(runtime, { cwd: runtime.cwd });
    expect(report.ok).toBe(false);
    const python = report.checks.find((check) => check.id === "tool.python");
    expect(python).toMatchObject({ status: "fail" });
    expect(python?.detail).toMatch(/python3 .* Install it with: /);
    // The build module is asked through python3, so it is skipped rather than listed twice.
    expect(report.checks.find((check) => check.id === "tool.build")).toMatchObject({ status: "skipped" });
    expect(formatDoctor(report)).toMatch(/not ready: \d+ check\(s\) failed/);
  });

  it("says when the kit here records another generator", async () => {
    const kit = scratch("lockstep-doctor-kit-");
    const digests = { spec: `sha256:${"4".repeat(64)}`, project: null, lock: null, release: `sha256:${"5".repeat(64)}`, pins: `sha256:${"6".repeat(64)}` } as const;
    writeFileSync(join(kit, "artifact-manifest.json"), JSON.stringify({
      format: 2,
      generator: { name: "lockstep", version: "9.9.0", contract: 999, tree: `sha256:${"1".repeat(64)}` },
      graph: `sha256:${"2".repeat(64)}`,
      inputs: { fingerprint: inputsFingerprint(digests), ...digests },
      files: [],
    }));
    const runtime = createRuntimeContext({ cwd: kit, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(kit, "cache") });
    const report = await runDoctor(runtime, { cwd: kit, kitDir: kit });
    const row = report.checks.find((check) => check.id === "kit.generator");
    expect(row?.status).toBe("warn");
    expect(row?.detail).toContain("Lockstep 9.9.0 (contract 999");
  });
});
