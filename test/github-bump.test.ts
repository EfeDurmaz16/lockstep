import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseReleaseManifest, proveArtifactManifest } from "../src/artifact-proof.js";
import { diffIr, type Change } from "../src/impact.js";
import { writeGenerated } from "../src/write.js";
import { CHANGELOG_MARKER, carriedChangelog, changelogEntry, decideBump, levelOfChanges, mergeChangelog, nextVersion } from "../src/github/bump.js";
import { generateKit } from "../src/github/kit.js";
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
    expect(ts?.files.map((file) => file.file)).toContain("sdk.ts");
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
    expect(proveArtifactManifest(dir, release)).toMatch(/42 generated file hashes agree/);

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

  it("needs a base to compare with", async () => {
    const result = await run("bump", [harbor(2).path], { cwd: tempDir(), token: null });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--base");
  });
});
