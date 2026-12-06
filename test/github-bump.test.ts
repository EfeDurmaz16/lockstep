import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseReleaseManifest, proveArtifactManifest } from "../src/artifact-proof.js";
import { diffIr, type Change } from "../src/impact.js";
import { writeGenerated } from "../src/write.js";
import { CHANGELOG_MARKER, carriedChangelog, changelogEntry, decideBump, levelOfChanges, mergeChangelog, nextVersion } from "../src/github/bump.js";
import { generateRepoKit as generateKit, parseSpec, surfaceOfFile } from "../src/github/kit.js";
import type { ApiIR } from "../src/ir.js";
import { loadProjectFile } from "../src/project.js";
import { computeSdkImpact } from "../src/github/sdk-impact.js";
import { harbor, run, tempDir } from "./helpers/github-fixture.js";

function change(partial: Partial<Change>): Change {
  return { id: "C01", kind: "safe", category: "field-added", path: "schema.A.x", surfaces: [], ...partial };
}

describe("semver bump from the diff", () => {
  it("maps breaking to major, additive to minor, the rest to patch", () => {
    expect(levelOfChanges([])).toBe("none");
    expect(levelOfChanges([change({ kind: "warning", category: "deprecated" })])).toBe("patch");
    expect(levelOfChanges([change({ category: "added-operation" })])).toBe("minor");
    expect(levelOfChanges([change({ category: "added-operation" }), change({ kind: "breaking", category: "enum-removed" })])).toBe("major");
  });

  it("shifts down one step below 1.0.0", () => {
    expect(nextVersion("1.4.2", "major")).toBe("2.0.0");
    expect(nextVersion("1.4.2", "minor")).toBe("1.5.0");
    expect(nextVersion("1.4.2", "patch")).toBe("1.4.3");
    expect(nextVersion("0.4.2", "major")).toBe("0.5.0");
    expect(nextVersion("0.4.2", "minor")).toBe("0.4.3");
    expect(nextVersion("0.4.2", "none")).toBe("0.4.2");
  });

  it("refuses to guess the next version after a pre-release", () => {
    expect(() => nextVersion("1.0.0-rc.1", "minor")).toThrow(/by hand/);
  });

  it("does not release an SDK whose generated code did not change", () => {
    const decision = decideBump("1.0.0", [change({ kind: "breaking", category: "nullable" })], false);
    expect(decision).toMatchObject({ level: "none", to: "1.0.0" });
    expect(decision.note).toMatch(/unchanged/);
  });

  it("releases a patch when code changed with no API change", () => {
    expect(decideBump("1.0.0", [], true)).toMatchObject({ level: "patch", to: "1.0.1" });
  });

  it("files the CLI and MCP server under agent/ as code, so a change there releases the kit", () => {
    const files = Object.keys(generateKit(harbor(1).ir, { specText: harbor(1).text }));
    expect(surfaceOfFile("agent/cli.ts")).toBe("cli");
    expect(surfaceOfFile("cli-surface.json")).toBe("cli");
    expect(surfaceOfFile("agent/mcp-server.ts")).toBe("mcp");
    expect(surfaceOfFile("mcp/tools.snapshot.json")).toBe("mcp");
    // Every file the kit writes under agent/ or mcp/ counts as CLI or MCP code, never as a release file.
    const agentFiles = files.filter((file) => file.startsWith("agent/") || file.startsWith("mcp/"));
    expect(agentFiles.length).toBeGreaterThan(10);
    expect(agentFiles.filter((file) => surfaceOfFile(file) === "release")).toEqual([]);
  });

  it("reads Harbor v1 to v2 as breaking for all three SDKs", () => {
    const v1 = harbor(1);
    const v2 = harbor(2);
    const impact = computeSdkImpact({ before: v1.ir, after: v2.ir, report: diffIr(v1.ir, v2.ir) });
    expect(impact.kit).toMatchObject({ level: "major", from: "0.1.0", to: "0.2.0", because: ["C01", "C06", "C03"] });
    for (const surface of ["typescript", "python", "go"]) {
      expect(impact.surfaces.find((row) => row.surface === surface)?.bump, surface).toMatchObject({ level: "major", to: "0.2.0" });
    }
    const ts = impact.surfaces.find((row) => row.surface === "typescript");
    expect(ts?.methods.find((method) => method.operationId === "listShipments")).toMatchObject({ name: "client.shipments.list", status: "added", breaking: false });
    expect(ts?.methods.find((method) => method.operationId === "createShipment")).toMatchObject({ status: "changed", breaking: true, changeIds: ["C06"] });
    // sdk.ts re-exports the module tree; the files that change are under sdk/.
    expect(ts?.files.some((file) => file.file.startsWith("sdk/"))).toBe(true);
    // Operations the diff does not touch are not listed.
    expect(ts?.methods.some((method) => method.operationId === "getHealth")).toBe(false);
  });
});

describe("changelog", () => {
  const breaking = change({ id: "C03", kind: "breaking", category: "enum-removed", path: "schema.Order.status", before: "cancelled" });
  const added = change({ id: "C20", category: "added-operation", path: "GET /v1/shipments", operationId: "listShipments" });

  it("groups an entry into Breaking and Added, with change ids", () => {
    const entry = changelogEntry("0.2.0", [added, breaking]);
    expect(entry).toMatch(/^## \[0\.2\.0\]\n\n### Breaking\n\n- `Order\.status` no longer accepts `cancelled`\..*\(C03\)\n\n### Added\n\n- `GET \/v1\/shipments` is new/);
  });

  it("replaces the section for the same version instead of adding a second one", () => {
    const first = mergeChangelog("# Changelog\n\n## [0.1.0]\n\n- Generated Harbor SDK release.\n", "0.2.0", changelogEntry("0.2.0", [breaking]));
    const second = mergeChangelog(first, "0.2.0", changelogEntry("0.2.0", [breaking, added]));
    expect(second.match(/^## \[0\.2\.0\]/gm)).toHaveLength(1);
    expect(second).toContain("### Added");
    expect(second).toContain("## [0.1.0]\n\n- Generated Harbor SDK release.");
    expect(second.indexOf("## [0.2.0]")).toBeLessThan(second.indexOf("## [0.1.0]"));
    expect(mergeChangelog(second, "0.2.0", changelogEntry("0.2.0", [breaking, added]))).toBe(second);
  });

  it("survives regeneration and the artifact proof, and a hand-written changelog does not", () => {
    const v2 = harbor(2);
    const dir = tempDir("lockstep-bump-kit-");
    const changelog = mergeChangelog(undefined, "0.2.0", changelogEntry("0.2.0", [breaking]));
    const files = generateKit(v2.ir, { specText: v2.text, version: "0.2.0", changelog });
    writeGenerated(dir, files);
    expect(readFileSync(join(dir, "CHANGELOG.md"), "utf8")).toBe(changelog);
    expect(carriedChangelog(dir)).toBe(changelog);
    const release = parseReleaseManifest(JSON.parse(files["release-manifest.json"]!));
    // Every hash the manifest records agrees (main's kit had 42 files; the integrated one has more).
    const recorded = (JSON.parse(files["artifact-manifest.json"]!) as { files: unknown[] }).files.length;
    expect(proveArtifactManifest(dir, release)).toContain(`${recorded} generated file hashes agree`);

    // Without the marker the file is not an input: the proof regenerates the default and sees the edit.
    writeFileSync(join(dir, "CHANGELOG.md"), changelog.replace(`${CHANGELOG_MARKER}\n`, ""));
    expect(carriedChangelog(dir)).toBeUndefined();
    expect(() => proveArtifactManifest(dir, release)).toThrow(/CHANGELOG\.md/);
  });
});

describe("lockstep bump", () => {
  it("prints the plan and writes nothing without --write", async () => {
    const dir = tempDir();
    const result = await run("bump", [harbor(2).path, "--base-spec", harbor(1).path], { cwd: dir, token: null });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("BUMP 0.1.0 -> 0.2.0");
    expect(result.stdout).toContain("### Breaking");
    expect(result.stdout).toContain("Dry run: nothing written");
  });

  /** `lockstep generate` as src/cli.ts runs it: version from lockstep.yaml, changelog carried from the kit. */
  function generateInto(kit: string, projectPath: string, spec: { ir: ApiIR; text: string }): void {
    writeGenerated(kit, generateKit(spec.ir, { project: loadProjectFile(projectPath), specText: spec.text, changelog: carriedChangelog(kit) }));
  }

  /** A project folder: lockstep.yaml, and the kit Harbor v1 generates. */
  function bumpProject(): { dir: string; projectPath: string; kit: string } {
    const dir = tempDir("lockstep-bump-twice-");
    const projectPath = join(dir, "lockstep.yaml");
    writeFileSync(projectPath, "name: Harbor\napi:\n  spec: ./openapi.yaml\ngenerate:\n  out: ./kit\n");
    const kit = join(dir, "kit");
    generateInto(kit, projectPath, harbor(1));
    return { dir, projectPath, kit };
  }

  it("bumps once for one diff, however often it reruns after generate", async () => {
    const { dir, projectPath, kit } = bumpProject();
    const args = [harbor(2).path, "--base-spec", harbor(1).path, "--kit", kit, "--write"];
    const outputs: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const result = await run("bump", args, { cwd: dir, token: null, project: loadProjectFile(projectPath) });
      expect(result.code, result.stderr).toBe(0);
      outputs.push(result.stdout);
      generateInto(kit, projectPath, harbor(2));
    }
    expect(outputs[0]).toContain("BUMP 0.1.0 -> 0.2.0");
    expect(outputs[1]).toContain("BUMP 0.1.0 -> 0.2.0");
    expect(outputs[1]).toContain("Already bumped");
    expect(outputs[2]).toContain("Already bumped");
    expect(readFileSync(projectPath, "utf8")).toContain("version: 0.2.0");
    expect(JSON.parse(readFileSync(join(kit, "release-manifest.json"), "utf8")).version).toBe("0.2.0");
    const changelog = readFileSync(join(kit, "CHANGELOG.md"), "utf8");
    expect(changelog.match(/^## \[/gm)).toHaveLength(2);
    expect(changelog.match(/^## \[0\.2\.0\]/gm)).toHaveLength(1);
  });

  it("re-bumps from the same base when the diff grows, and keeps one section", async () => {
    const { dir, projectPath, kit } = bumpProject();
    // First push: only an additive change. Below 1.0 that is a patch.
    const additive = join(dir, "additive.yaml");
    writeFileSync(additive, harbor(1).text.replace("phone: { type: string, nullable: true }", "phone: { type: string, nullable: true }\n        fax: { type: string }"));
    const first = await run("bump", [additive, "--base-spec", harbor(1).path, "--kit", kit, "--write"], { cwd: dir, token: null, project: loadProjectFile(projectPath) });
    expect(first.stdout).toContain("BUMP 0.1.0 -> 0.1.1");
    generateInto(kit, projectPath, { ir: parseSpec(additive, readFileSync(additive, "utf8")), text: readFileSync(additive, "utf8") });
    // Second push on the same pull request: now breaking. Still measured from 0.1.0, not from 0.1.1.
    const second = await run("bump", [harbor(2).path, "--base-spec", harbor(1).path, "--kit", kit, "--write"], { cwd: dir, token: null, project: loadProjectFile(projectPath) });
    expect(second.stdout).toContain("BUMP 0.1.0 -> 0.2.0");
    const changelog = readFileSync(join(kit, "CHANGELOG.md"), "utf8");
    expect(changelog).not.toContain("## [0.1.1]");
    expect(changelog.match(/^## \[0\.2\.0\]/gm)).toHaveLength(1);
  });

  it("with --base, reads the version at the merge base, so a committed bump is not bumped again", async () => {
    const dir = tempDir("lockstep-bump-git-");
    const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    const projectPath = join(dir, "lockstep.yaml");
    writeFileSync(projectPath, "name: Harbor\napi:\n  spec: ./openapi.yaml\ngenerate:\n  out: ./kit\npublish:\n  version: 0.4.0\n");
    writeFileSync(join(dir, "openapi.yaml"), harbor(1).text);
    git("add", ".");
    git("commit", "-q", "-m", "v1");
    git("checkout", "-q", "-b", "change");
    writeFileSync(join(dir, "openapi.yaml"), harbor(2).text);
    const spec = join(dir, "openapi.yaml");
    const v2 = { ir: parseSpec(spec, harbor(2).text), text: harbor(2).text };
    for (let push = 0; push < 2; push += 1) {
      const result = await run("bump", [spec, "--base", "main", "--write"], { cwd: dir, token: null, project: loadProjectFile(projectPath) });
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toContain("BUMP 0.4.0 -> 0.5.0");
      expect(result.stdout).toMatch(/read from publish\.version at [0-9a-f]{7}/);
      generateInto(join(dir, "kit"), projectPath, v2);
      git("add", ".");
      git("commit", "-q", "-m", `push ${push}`);
    }
    expect(readFileSync(projectPath, "utf8")).toContain("version: 0.5.0");
    expect(readFileSync(join(dir, "kit/CHANGELOG.md"), "utf8").match(/^## \[/gm)).toHaveLength(1);
  });

  it("needs a base to compare with", async () => {
    const result = await run("bump", [harbor(2).path], { cwd: tempDir(), token: null });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--base");
  });
});
