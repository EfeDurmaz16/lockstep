import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARTIFACT_CHECK_IDS, MINIMUM_PYRIGHT_COMPLETENESS, formatArtifactProof, parseReleaseManifest, proveArtifactManifest, provePyright, proveReleaseIrVersion, resolveArtifactTool, type ArtifactProofReport } from "../src/artifact-proof.js";

const MANIFEST = {
  format: 1,
  version: "1.2.3",
  irSha256: "a".repeat(64),
  npm: { name: "@acme/api", bin: "acme", files: ["README.md", "dist/sdk.mjs", "package.json"] },
  python: {
    distribution: "acme-api",
    import: "acme_api",
    wheelFiles: ["acme_api/__init__.py", "acme_api/py.typed"],
    sdistFiles: ["acme_api-1.2.3/README.md", "acme_api-1.2.3/src/acme_api/__init__.py"],
  },
  quickstarts: { typescript: "quickstart.mjs", pythonSync: "quickstart.py", pythonAsync: "quickstart_async.py" },
  smokeTests: { typescript: "tests/smoke.mjs", python: "tests/smoke.py" },
};

describe("artifact proof contract", () => {
  it("parses a canonical manifest with exact, sorted artifact contents", () => {
    expect(parseReleaseManifest(MANIFEST)).toEqual(MANIFEST);
  });

  it("refuses nondeterministic, duplicate, unsafe, or unbound manifests", () => {
    expect(() => parseReleaseManifest({ ...MANIFEST, npm: { ...MANIFEST.npm, files: ["package.json", "README.md"] } })).toThrow(/must be sorted/);
    expect(() => parseReleaseManifest({ ...MANIFEST, npm: { ...MANIFEST.npm, files: ["README.md", "README.md"] } })).toThrow(/duplicate/);
    expect(() => parseReleaseManifest({ ...MANIFEST, quickstarts: { ...MANIFEST.quickstarts, typescript: "../escape.mjs" } })).toThrow(/unsafe path/);
    expect(() => parseReleaseManifest({ ...MANIFEST, irSha256: "not-a-hash" })).toThrow(/SHA-256/);
  });

  it("keeps stable IDs and renders only recorded evidence", () => {
    expect(MINIMUM_PYRIGHT_COMPLETENESS).toBe(0.75);
    expect(new Set(ARTIFACT_CHECK_IDS).size).toBe(ARTIFACT_CHECK_IDS.length);
    expect(ARTIFACT_CHECK_IDS).toContain("npm.consumer.cjs");
    expect(ARTIFACT_CHECK_IDS).toContain("python.wheel.pyright");
    expect(ARTIFACT_CHECK_IDS).toContain("python.sdist.pyright");
    expect(ARTIFACT_CHECK_IDS).toContain("release.ir-version");
    expect(ARTIFACT_CHECK_IDS).toContain("release.artifact-manifest");
    const report: ArtifactProofReport = {
      format: 1,
      ok: false,
      package: { npm: "@acme/api", pypi: "acme-api", version: "1.2.3" },
      checks: [{ id: "python.wheel.pyright", status: "failed", evidence: "npx exited 1" }],
    };
    expect(formatArtifactProof(report)).toBe("FAIL artifact proof @acme/api / acme-api 1.2.3\nFAILED  python.wheel.pyright  npx exited 1\n");
  });

  it("represents prior-release evidence without a stateful generated history", () => {
    const current = parseReleaseManifest(MANIFEST);
    expect(proveReleaseIrVersion(current, current, false)).toContain("keeps IR");
    expect(() => proveReleaseIrVersion(current, { ...current, irSha256: "b".repeat(64) }, false)).toThrow(/cannot reuse/);
    expect(proveReleaseIrVersion({ ...current, version: "2.0.0", irSha256: "b".repeat(64) }, current, false)).toContain("permits IR change");
    expect(() => proveReleaseIrVersion(current, undefined, false)).toThrow(/previous manifest/);
    expect(proveReleaseIrVersion(current, undefined, true)).toContain("initial release");
  });

  it("resolves compiler tools from Lockstep when the generated kit has no node_modules", () => {
    const kit = mkdtempSync(join(tmpdir(), "lockstep-kit-no-deps-"));
    const tsc = resolveArtifactTool("typescript");
    expect(existsSync(join(kit, "node_modules"))).toBe(false);
    expect(existsSync(tsc)).toBe(true);
    expect(tsc.startsWith(kit)).toBe(false);
  });

  it("records measured Pyright completeness and enforces the PR55 transition floor", () => {
    const output = (score: number, errors = 0) => JSON.stringify({
      summary: { errorCount: errors },
      typeCompleteness: { completenessScore: score },
    });
    expect(provePyright(output(0.7634011090573013))).toBe("Pyright completeness 0.7634011090573013 with 0 errors");
    expect(() => provePyright(output(0.74))).toThrow(/expected at least 0.75/);
    expect(() => provePyright(output(1, 1))).toThrow(/reported 1 errors/);
  });

  it("replays artifact hashes and rejects a tampered generated file", () => {
    const kit = mkdtempSync(join(tmpdir(), "lockstep-artifact-manifest-"));
    const text = "generated\n";
    writeFileSync(join(kit, "sdk.ts"), text);
    writeFileSync(join(kit, "artifact-manifest.json"), `${JSON.stringify({
      format: 1,
      irSha256: MANIFEST.irSha256,
      self: "excluded",
      files: [{ path: "sdk.ts", bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") }],
    })}\n`);
    const release = parseReleaseManifest(MANIFEST);
    expect(proveArtifactManifest(kit, release)).toContain("1 generated file hashes agree");
    writeFileSync(join(kit, "sdk.ts"), "tampered\n");
    expect(() => proveArtifactManifest(kit, release)).toThrow(/differs from artifact manifest/);
  });
});
