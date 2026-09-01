import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARTIFACT_CHECK_IDS, MINIMUM_PYRIGHT_COMPLETENESS, formatArtifactProof, parseReleaseManifest, proveArtifactManifest, provePyright, proveReleaseIrVersion, resolveArtifactTool, runArtifactProof, type ArtifactCommandRunner, type ArtifactProofReport } from "../src/artifact-proof.js";
import { generateSurfaces } from "../src/generate.js";
import type { ApiIR } from "../src/ir.js";
import { writeGenerated } from "../src/write.js";

const MANIFEST = {
  format: 1,
  version: "1.2.3",
  irSha256: "a".repeat(64),
  generatedSha256: "c".repeat(64),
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

const materializationRunner: ArtifactCommandRunner = (command, args, options) => {
  const releaseAt = () => JSON.parse(readFileSync(join(options.cwd, "release-manifest.json"), "utf8")) as {
    version: string;
    npm: { name: string; files: string[] };
    python: { wheelFiles: string[]; sdistFiles: string[] };
  };
  if (command === "npm" && args[0] === "pack") {
    const release = releaseAt();
    const destination = args[args.indexOf("--pack-destination") + 1]!;
    const filename = `proof-fixture-${release.version}.tgz`;
    mkdirSync(destination, { recursive: true });
    writeFileSync(join(destination, filename), `npm ${release.version}\n`);
    return {
      status: 0,
      stdout: JSON.stringify([{ filename, files: release.npm.files.map((path) => ({ path })) }]),
      stderr: "",
    };
  }
  if (command === "python3" && args[0] === "-m" && args[1] === "build") {
    const release = releaseAt();
    const destination = args[args.indexOf("--outdir") + 1]!;
    mkdirSync(destination, { recursive: true });
    writeFileSync(join(destination, `proof_fixture-${release.version}-py3-none-any.whl`), `wheel ${release.version}\n`);
    writeFileSync(join(destination, `proof_fixture-${release.version}.tar.gz`), `sdist ${release.version}\n`);
  }
  if (command === "python3" && args[0] === "-c") {
    const release = releaseAt();
    const archive = args[2] ?? "";
    return {
      status: 0,
      stdout: JSON.stringify(archive.endsWith(".whl") ? release.python.wheelFiles : release.python.sdistFiles),
      stderr: "",
    };
  }
  if (command === process.execPath && args.includes("--verifytypes")) {
    return {
      status: 0,
      stdout: JSON.stringify({ summary: { errorCount: 0 }, typeCompleteness: { completenessScore: 1 } }),
      stderr: "",
    };
  }
  return { status: 0, stdout: "", stderr: "" };
};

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
    expect(() => parseReleaseManifest({ ...MANIFEST, generatedSha256: "not-a-hash" })).toThrow(/generatedSha256/);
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
    expect(() => proveReleaseIrVersion(current, { ...current, irSha256: "b".repeat(64) }, false)).toThrow(/changed IR cannot reuse/);
    expect(() => proveReleaseIrVersion(current, { ...current, generatedSha256: "d".repeat(64) }, false)).toThrow(/changed generated bytes cannot reuse/);
    expect(proveReleaseIrVersion({ ...current, version: "1.2.4", generatedSha256: "d".repeat(64) }, current, false)).toContain("permits IR change");
    expect(proveReleaseIrVersion({ ...current, version: "2.0.0", irSha256: "b".repeat(64) }, current, false)).toContain("permits IR change");
    expect(() => proveReleaseIrVersion(current, undefined, false)).toThrow(/previous manifest/);
    expect(proveReleaseIrVersion(current, undefined, true)).toContain("initial release");
  });

  it("materializes two releases from one kit directory without changing prior archives", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-artifact-releases-"));
    const history = mkdtempSync(join(tmpdir(), "lockstep-artifact-history-"));
    const generateVersion = (version: string): Record<string, string> => generateSurfaces(
      { ...API, version },
      { specText: `openapi: 3.1.0\ninfo:\n  title: Proof Fixture\n  version: ${version}\npaths: {}\n` },
    ).files;

    const firstFiles = generateVersion("1.2.3");
    writeGenerated(dir, firstFiles);
    const first = runArtifactProof(dir, { initialRelease: true, runner: materializationRunner });
    expect(first.ok, formatArtifactProof(first)).toBe(true);
    const firstArtifacts = Object.values(first.artifacts ?? {}).filter((value): value is string => typeof value === "string");
    const firstArchiveBytes = new Map(firstArtifacts.map((path) => [path, readFileSync(join(dir, "release", path))]));
    const previousManifestPath = join(history, "release-manifest.json");
    writeFileSync(previousManifestPath, firstFiles["release-manifest.json"]!);

    const secondFiles = generateVersion("1.3.0");
    writeGenerated(dir, secondFiles);
    const second = runArtifactProof(dir, { previousManifestPath, runner: materializationRunner });
    expect(second.ok, formatArtifactProof(second)).toBe(true);
    expect(second.artifacts).toBeDefined();
    for (const path of firstArtifacts) {
      expect(readFileSync(join(dir, "release", path))).toEqual(firstArchiveBytes.get(path));
    }
    const expectedSums = `${Object.entries(second.artifacts!.sha256).map(([path, hash]) => `${hash}  ${path}`).join("\n")}\n`;
    expect(readFileSync(join(dir, "release", "SHA256SUMS"), "utf8")).toBe(expectedSums);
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
    expect(npmArgs).toContain("--ignore-scripts");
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
