import { chmodSync, existsSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ArtifactCommandRunner } from "../src/artifact-proof.js";
import { generateSurfaces } from "./helpers/compat.js";
import { run as publishCommand } from "../src/commands/publish.js";
import { runPublish } from "../src/publish.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { writeGenerated } from "../src/write.js";
import { API, materializationRunner } from "./helpers/artifact-proof-fixture.js";

/** The proof fixture's spec text; the kit preserves it as openapi.yaml. */
const PROOF_SPEC = "openapi: 3.1.0\ninfo:\n  title: Proof Fixture\n  version: 1.2.3\npaths: {}\n";

function kit(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-publish-toolchain-"));
  writeGenerated(dir, generateSurfaces(API, { specText: PROOF_SPEC }).files);
  return dir;
}

/** The fixture runner on a machine with npm 12 and no Python build module or twine. */
function without(modules: string[], base: ArtifactCommandRunner = materializationRunner): { runner: ArtifactCommandRunner; calls: string[] } {
  const calls: string[] = [];
  const runner: ArtifactCommandRunner = (command, args, options) => {
    calls.push(`${command} ${args.join(" ")}`);
    if (command === "npm" && args[0] === "--version") return { status: 0, stdout: "12.2.1\n", stderr: "" };
    if (command === "python3" && args[0] === "-c" && modules.some((module) => (args[1] ?? "").includes(`'${module}'`))) {
      return { status: 1, stdout: "", stderr: "ModuleNotFoundError" };
    }
    return base(command, args, options);
  };
  return { runner, calls };
}

describe("publish on the documented runtime", () => {
  it("dry-runs on Node 22 with npm 12, proving contents without claiming reproducible bytes", () => {
    const dir = kit();
    const { runner } = without([]);
    const commands: string[][] = [];
    const report = runPublish(dir, { npm: true, pypi: true, live: false, initialRelease: true, proofRunner: runner, nodeVersion: "v22.23.2" }, (command) => {
      commands.push(command);
      return { ok: true, detail: "ok" };
    });
    expect(report.ok, report.lines.join("\n")).toBe(true);
    expect(report.toolchain).toBe("local");
    const pack = report.proof?.checks.find((check) => check.id === "npm.pack.contents");
    expect(pack?.evidence).toContain("local toolchain Node v22.23.2, npm 12.2.1: contents proved, bytes not reproducible");
    expect(report.lines.join("\n")).toContain("A live upload needs Node 26.7.0 and npm 11.19.0.");
    expect(commands.map((command) => command[1])).toEqual(["publish", "-m"]);
  });

  it("never writes local-toolchain archives into the kit's immutable release folder", () => {
    const dir = kit();
    const { runner } = without([]);
    const commands: string[][] = [];
    runPublish(dir, { npm: true, pypi: false, live: false, initialRelease: true, proofRunner: runner, nodeVersion: "v22.23.2" }, (command) => {
      commands.push(command);
      return { ok: true, detail: "ok" };
    });
    expect(existsSync(join(dir, "release"))).toBe(false);
    const tarball = commands[0]?.[2] ?? "";
    expect(tarball.startsWith(join(dir, "release"))).toBe(false);
    expect(existsSync(tarball)).toBe(false);
  });

  it("refuses a live upload on a toolchain that cannot reproduce the bytes, before building", () => {
    const { runner, calls } = without([]);
    const report = runPublish(kit(), {
      npm: true,
      pypi: false,
      live: true,
      initialRelease: true,
      identity: { version: "1.2.3", npm: { name: "proof-fixture" } },
      proofRunner: runner,
      nodeVersion: "v22.23.2",
    }, () => ({ ok: true, detail: "" }));
    expect(report.ok).toBe(false);
    expect(report.proof).toBeUndefined();
    expect(report.lines.join("\n")).toContain("a live upload needs Node 26.7.0 and npm 11.19.0");
    expect(calls.some((call) => call.startsWith("npm pack") || call.includes("-m build"))).toBe(false);
  });

  it("names a missing build module and twine one line each, exits 2, and builds nothing (lockstep publish)", async () => {
    // A real python3 that runs but has neither module, first on a real PATH: the command asks through runtime.spawn.
    const bin = mkdtempSync(join(tmpdir(), "lockstep-publish-bin-"));
    const real = ["/usr/bin/python3", "/usr/local/bin/python3", "/opt/homebrew/bin/python3"].find((path) => existsSync(path));
    expect(real).toBeDefined();
    writeFileSync(join(bin, "python3"), `#!/bin/sh\nfor arg in "$@"; do case "$arg" in *build*|*twine*) echo "No module named build" >&2; exit 1;; esac; done\nexec ${real} "$@"\n`);
    chmodSync(join(bin, "python3"), 0o755);
    symlinkSync(join(dirname(process.execPath), "npm"), join(bin, "npm"));
    const dir = kit();
    let out = "";
    const sink = { write: (text: string) => ((out += text), true) } as unknown as NodeJS.WriteStream;
    const runtime = createRuntimeContext({ cwd: dir, processEnv: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir }, cacheDir: join(dir, ".cache") });
    const code = await publishCommand({ command: "publish", argv: [dir, "--npm", "--pypi", "--initial-release"], stdout: sink, stderr: sink, runtime });
    expect(code).toBe(2);
    expect(out).toContain("publish refused: 2 tools are missing");
    expect(out).toContain("the Python build module is needed to build the Python wheel and sdist. Install it with: python3 -m pip install build==1.3.0");
    expect(out).toContain("twine is needed to check the Python package for PyPI. Install it with: python3 -m pip install twine");
    expect(existsSync(join(dir, "release"))).toBe(false);
  });

  it("does not ask for twine when only npm is a target", () => {
    const { runner } = without(["twine"]);
    const report = runPublish(kit(), { npm: true, pypi: false, live: false, initialRelease: true, proofRunner: runner, nodeVersion: "v22.23.2" }, () => ({ ok: true, detail: "" }));
    expect(report.ok, report.lines.join("\n")).toBe(true);
  });

  it("passes a dry run whose only npm refusal is a higher version already on the registry, and says what a live upload needs", () => {
    const { runner } = without([]);
    const taken = 'npm error Cannot implicitly apply the "latest" tag because previously published version 6.41.0 is higher than the new version 1.2.3. You must specify a tag using --tag.';
    const report = runPublish(kit(), { npm: true, pypi: false, live: false, initialRelease: true, proofRunner: runner, nodeVersion: "v22.23.2" }, () => ({ ok: false, detail: taken }));
    expect(report.ok, report.lines.join("\n")).toBe(true);
    expect(report.lines.join("\n")).toContain("WARN the registry already has proof-fixture@6.41.0, higher than 1.2.3: a live upload needs publish.version above 6.41.0, or an explicit dist tag.");
    const live = runPublish(kit(), { npm: true, pypi: false, live: true, initialRelease: true, proofRunner: runner, nodeVersion: "v22.23.2" }, () => ({ ok: false, detail: taken }));
    expect(live.ok).toBe(false);
  });

  it("keeps the pinned toolchain's evidence and release folder unchanged", () => {
    const dir = kit();
    const report = runPublish(dir, { npm: true, pypi: false, live: false, initialRelease: true, proofRunner: materializationRunner, nodeVersion: "v26.7.0" }, () => ({ ok: true, detail: "ok" }));
    expect(report.ok, report.lines.join("\n")).toBe(true);
    expect(report.toolchain).toBe("pinned");
    expect(report.proof?.checks.find((check) => check.id === "npm.pack.contents")?.evidence).toMatch(/; Node 26\.7\.0, npm 11\.19\.0$/);
    expect(existsSync(join(dir, "release", "SHA256SUMS"))).toBe(true);
  });
});
