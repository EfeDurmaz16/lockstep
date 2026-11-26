import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ArtifactCommandRunner } from "../src/artifact-proof.js";
import { generateSurfaces } from "./helpers/compat.js";
import { runPublish } from "../src/publish.js";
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

  it("names a missing build module and twine in one refusal before building", () => {
    const { runner, calls } = without(["build", "twine"]);
    const report = runPublish(kit(), { npm: true, pypi: true, live: false, initialRelease: true, proofRunner: runner, nodeVersion: "v22.23.2" }, () => ({ ok: true, detail: "" }));
    expect(report.ok).toBe(false);
    const text = report.lines.join("\n");
    expect(report.lines[0]).toBe("publish refused:");
    expect(text).toContain("the Python build module; found nothing. Fix: python3 -m pip install build==1.3.0");
    expect(text).toContain("twine for the PyPI check; found nothing. Fix: python3 -m pip install twine");
    expect(calls.some((call) => call.includes("-m build"))).toBe(false);
  });

  it("does not ask for twine when only npm is a target", () => {
    const { runner } = without(["twine"]);
    const report = runPublish(kit(), { npm: true, pypi: false, live: false, initialRelease: true, proofRunner: runner, nodeVersion: "v22.23.2" }, () => ({ ok: true, detail: "" }));
    expect(report.ok, report.lines.join("\n")).toBe(true);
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
