import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARTIFACT_CHECK_IDS, MINIMUM_PYRIGHT_COMPLETENESS, formatArtifactProof, parseReleaseManifest, proveArtifactManifest, provePyright, provePyrightConsumer, proveReleaseIrVersion, resolveArtifactTool, runArtifactProof, type ArtifactProofReport } from "../src/artifact-proof.js";
import { generateSurfaces } from "../src/generate.js";
import type { ApiIR } from "../src/ir.js";
import { writeGenerated } from "../src/write.js";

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

const API: ApiIR = {
  name: "Proof Fixture",
  version: "1.2.3",
  baseUrl: "https://api.example.test",
  auth: "none",
  resources: [],
  schemas: {},
  source: { openapi: "3.1.0", pathCount: 0, operationCount: 0 },
  omitted: [],
};

function generatedKit(): { dir: string; release: ReturnType<typeof parseReleaseManifest> } {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-artifact-manifest-"));
  const files = generateSurfaces(API, { specText: "openapi: 3.1.0\ninfo:\n  title: Proof Fixture\n  version: 1.2.3\npaths: {}\n" }).files;
  writeGenerated(dir, files);
  return { dir, release: parseReleaseManifest(JSON.parse(files["release-manifest.json"]!)) };
}

function tamperAndRehash(dir: string, path: string, contents: string): void {
  writeFileSync(join(dir, path), contents);
  const manifestPath = join(dir, "artifact-manifest.json");
  const artifact = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string; bytes: number; sha256: string }>;
  };
  const entry = artifact.files.find((candidate) => candidate.path === path);
  if (!entry) throw new Error(`missing artifact row for ${path}`);
  entry.bytes = Buffer.byteLength(contents);
  entry.sha256 = createHash("sha256").update(contents).digest("hex");
  writeFileSync(manifestPath, `${JSON.stringify(artifact, null, 2)}\n`);
}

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
    expect(MINIMUM_PYRIGHT_COMPLETENESS).toBe(1);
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

  it("requires complete package-owned types and a diagnostic-free strict consumer", () => {
    const output = (score: number, errors = 0) => JSON.stringify({
      summary: { errorCount: errors },
      typeCompleteness: { completenessScore: score },
    });
    expect(provePyright(output(1))).toBe("Pyright completeness 1 with 0 errors");
    expect(() => provePyright(output(0.999))).toThrow(/expected at least 1/);
    expect(() => provePyright(output(1, 1))).toThrow(/reported 1 errors/);
    expect(provePyrightConsumer(JSON.stringify({ summary: { filesAnalyzed: 1, errorCount: 0, warningCount: 0, informationCount: 0 } }))).toBe("strict installed consumer has 0 diagnostics across 1 file");
    expect(() => provePyrightConsumer(JSON.stringify({ summary: { filesAnalyzed: 1, errorCount: 0, warningCount: 1, informationCount: 0 } }))).toThrow(/0\/1\/0/);
    expect(() => provePyrightConsumer(JSON.stringify({ summary: { filesAnalyzed: 0, errorCount: 0, warningCount: 0, informationCount: 0 } }))).toThrow(/analyzed no files/);
  });

  it("replays artifact hashes and rejects a tampered generated file", () => {
    const { dir, release } = generatedKit();
    expect(proveArtifactManifest(dir, release)).toContain("generated file hashes agree");
    writeFileSync(join(dir, "sdk.ts"), "tampered\n");
    expect(() => proveArtifactManifest(dir, release)).toThrow(/differs from artifact manifest/);
  });

  it("rejects a deleted generated file even when its manifest row is also removed, before commands run", () => {
    const { dir } = generatedKit();
    const manifestPath = join(dir, "artifact-manifest.json");
    const artifact = JSON.parse(readFileSync(manifestPath, "utf8")) as { files: Array<{ path: string }> };
    artifact.files = artifact.files.filter((entry) => entry.path !== "AGENTS.md");
    writeFileSync(manifestPath, `${JSON.stringify(artifact, null, 2)}\n`);
    rmSync(join(dir, "AGENTS.md"));
    const commands: string[] = [];
    const report = runArtifactProof(dir, {
      initialRelease: true,
      releaseDir: false,
      runner: (command) => {
        commands.push(command);
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    expect(report.ok).toBe(false);
    expect(report.checks.find((check) => check.id === "release.artifact-manifest")?.evidence).toMatch(/file set differs/);
    expect(commands).toEqual([]);
  });

  it("pins SOURCE_DATE_EPOCH for packers regardless of the ambient environment", () => {
    const { dir } = generatedKit();
    const previous = process.env.SOURCE_DATE_EPOCH;
    process.env.SOURCE_DATE_EPOCH = "1700000000";
    const epochs = new Set<string | undefined>();
    try {
      runArtifactProof(dir, {
        initialRelease: true,
        releaseDir: false,
        runner: (_command, _args, options) => {
          epochs.add(options.env.SOURCE_DATE_EPOCH);
          return { status: 1, stdout: "", stderr: "stop" };
        },
      });
    } finally {
      if (previous === undefined) delete process.env.SOURCE_DATE_EPOCH;
      else process.env.SOURCE_DATE_EPOCH = previous;
    }
    expect([...epochs]).toEqual(["946684800"]);
  });

  it("reports bounded redacted subprocess context with an actionable prerequisite hint", () => {
    const { dir } = generatedKit();
    let npmArgs: string[] = [];
    const report = runArtifactProof(dir, {
      initialRelease: true,
      releaseDir: false,
      runner: (command, args) => {
        if (command === "npm") npmArgs = args;
        return {
          status: 1,
          stdout: "",
          stderr: `npm error cache folder EPERM\nAuthorization: Bearer sk_${"x".repeat(32)}\n${"z".repeat(2_000)}`,
        };
      },
    });
    const evidence = report.checks.find((check) => check.id === "npm.pack.contents")?.evidence ?? "";
    expect(evidence).toContain("npm exited 1");
    expect(evidence).toContain("[REDACTED]");
    expect(evidence).not.toContain(`sk_${"x".repeat(32)}`);
    expect(evidence).toContain("set npm_config_cache to a writable isolated directory");
    expect(evidence.length).toBeLessThan(1_500);
    expect(npmArgs).toEqual(["--version"]);
  });

  it.each([
    ["sdk.ts", "export const compromised = true;\n"],
    ["pyproject.toml", "[build-system]\nrequires = [\"evil-backend\"]\nbuild-backend = \"evil.backend\"\n"],
  ])("rejects %s tamper even when its manifest hash is updated", (path, contents) => {
    const { dir, release } = generatedKit();
    tamperAndRehash(dir, path, contents);
    expect(() => proveArtifactManifest(dir, release)).toThrow(/content authority differs from regenerated IR/);
  });
});
