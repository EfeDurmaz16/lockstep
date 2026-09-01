import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateSurfaces } from "../src/generate.js";
import { parseReleaseManifest } from "../src/artifact-proof.js";
import { canonicalIrSha256, parseArtifactManifest, pythonArchiveVersion } from "../src/release-artifacts.js";
import type { ApiIR } from "../src/ir.js";
import { writeGenerated } from "../src/write.js";

const API: ApiIR = {
  name: "Release Fixture",
  version: "1.2.3",
  baseUrl: "https://api.example.test",
  auth: "bearer",
  resources: [],
  schemas: {},
  source: { openapi: "3.1.0", pathCount: 0, operationCount: 0 },
  omitted: [],
};

describe("generated release authority", () => {
  it("emits deterministic changelog, exact release members, and finite artifact hashes", () => {
    const first = generateSurfaces(API).files;
    const second = generateSurfaces(API).files;
    expect(first["CHANGELOG.md"]).toContain("## [1.2.3]");
    expect(first["release-manifest.json"]).toBe(second["release-manifest.json"]);
    expect(first["artifact-manifest.json"]).toBe(second["artifact-manifest.json"]);

    const release = parseReleaseManifest(JSON.parse(first["release-manifest.json"]!));
    expect(release.npm.files).toContain("artifact-manifest.json");
    expect(release.npm.files).toContain("release-manifest.json");
    expect(release.python.wheelFiles).toContain("release_fixture/py.typed");
    expect(release.python.sdistFiles).toContain("release_fixture-1.2.3/artifact-manifest.json");

    const artifact = parseArtifactManifest(JSON.parse(first["artifact-manifest.json"]!));
    expect(artifact.self).toBe("excluded");
    expect(artifact.irSha256).toBe(release.irSha256);
    expect(artifact.files.some((entry) => entry.path === "artifact-manifest.json")).toBe(false);
    expect(artifact.files.some((entry) => entry.path === "release-manifest.json")).toBe(true);
    expect(artifact.files.every((entry) => entry.bytes >= 0 && /^[a-f0-9]{64}$/.test(entry.sha256))).toBe(true);
  });

  it("hashes recursively canonical IR independently of object insertion order", () => {
    const reordered = {
      omitted: [],
      source: { operationCount: 0, pathCount: 0, openapi: "3.1.0" },
      schemas: {},
      resources: [],
      auth: "bearer",
      baseUrl: "https://api.example.test",
      version: "1.2.3",
      name: "Release Fixture",
    } as ApiIR;
    expect(canonicalIrSha256(reordered)).toBe(canonicalIrSha256(API));
  });

  it("normalizes common Python prereleases and rejects archive names it cannot prove", () => {
    expect(pythonArchiveVersion("1.2.3-beta.4")).toBe("1.2.3b4");
    expect(pythonArchiveVersion("1.2.3-pre.2")).toBe("1.2.3rc2");
    expect(pythonArchiveVersion("1.2.3-rc.1")).toBe("1.2.3rc1");
    expect(pythonArchiveVersion("1.2.3-preview.1")).toBe("1.2.3rc1");
    expect(() => pythonArchiveVersion("01.2.3")).toThrow(/no supported/);
    expect(() => pythonArchiveVersion("1.2.3-rc.01")).toThrow(/no supported/);
    expect(() => pythonArchiveVersion("1.2.3+build.1")).toThrow(/no supported/);
  });

  it("rejects malformed artifact manifests", () => {
    expect(() => parseArtifactManifest({ format: 1, irSha256: "x", self: "excluded", files: [] })).toThrow(/authority/);
    expect(() => parseArtifactManifest({ format: 1, irSha256: "a".repeat(64), self: "excluded", files: [
      { path: "../escape", bytes: 1, sha256: "b".repeat(64) },
    ] })).toThrow(/unsafe/);
  });

  it("matches actual npm, wheel, and sdist members including normalized prereleases", () => {
    const kit = mkdtempSync(join(tmpdir(), "lockstep-release-archives-"));
    const npmCache = mkdtempSync(join(tmpdir(), "lockstep-release-npm-cache-"));
    const pythonOut = join(kit, "python-dist");
    const files = generateSurfaces({ ...API, version: "1.0.0-alpha.17" }).files;
    writeGenerated(kit, files);
    const manifest = parseReleaseManifest(JSON.parse(files["release-manifest.json"]!));

    const packed = spawnSync("npm", ["pack", "--ignore-scripts", "--dry-run", "--json"], {
      cwd: kit,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: npmCache },
    });
    expect(packed.status, packed.stderr).toBe(0);
    const npm = JSON.parse(packed.stdout) as Array<{ files: Array<{ path: string }> }>;
    expect(npm[0]?.files.map((entry) => entry.path).sort()).toEqual(manifest.npm.files);

    const built = spawnSync("uv", ["build", "--offline", "--out-dir", pythonOut], {
      cwd: kit,
      encoding: "utf8",
      env: { ...process.env, UV_CACHE_DIR: "/tmp/lockstep-uv-cache" },
    });
    expect(built.status, built.stderr).toBe(0);
    const archiveNames = readdirSync(pythonOut);
    const wheel = join(pythonOut, archiveNames.find((name) => name.endsWith(".whl"))!);
    const sdist = join(pythonOut, archiveNames.find((name) => name.endsWith(".tar.gz"))!);
    expect(wheel).toContain("1.0.0a17");
    expect(sdist).toContain("1.0.0a17");
    const inspect = spawnSync("python3", ["-c", [
      "import json,sys,tarfile,zipfile",
      "print(json.dumps({'wheel': sorted(zipfile.ZipFile(sys.argv[1]).namelist()), 'sdist': sorted(tarfile.open(sys.argv[2]).getnames())}))",
    ].join(";"), wheel, sdist], { cwd: kit, encoding: "utf8" });
    expect(inspect.status, inspect.stderr).toBe(0);
    const actual = JSON.parse(inspect.stdout) as { wheel: string[]; sdist: string[] };
    expect(actual.wheel).toEqual(manifest.python.wheelFiles);
    expect(actual.sdist).toEqual(manifest.python.sdistFiles);
    expect(readFileSync(join(kit, "release-manifest.json"), "utf8")).toBe(files["release-manifest.json"]);
  }, 30_000);

  it("falls back before real archives can normalize a leading-zero version differently", () => {
    const kit = mkdtempSync(join(tmpdir(), "lockstep-release-leading-zero-"));
    const npmCache = mkdtempSync(join(tmpdir(), "lockstep-release-npm-cache-"));
    const pythonOut = join(kit, "python-dist");
    const files = generateSurfaces({ ...API, version: "01.2.3" }).files;
    writeGenerated(kit, files);
    const manifest = parseReleaseManifest(JSON.parse(files["release-manifest.json"]!));
    expect(manifest.version).toBe("0.1.0");
    expect(JSON.parse(files["package.json"]!) as { version: string }).toMatchObject({ version: "0.1.0" });
    expect(files["pyproject.toml"]).toContain('version = "0.1.0"');

    const packed = spawnSync("npm", ["pack", "--ignore-scripts", "--dry-run", "--json"], {
      cwd: kit,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: npmCache },
    });
    expect(packed.status, packed.stderr).toBe(0);
    const npm = JSON.parse(packed.stdout) as Array<{ files: Array<{ path: string }> }>;
    expect(npm[0]?.files.map((entry) => entry.path).sort()).toEqual(manifest.npm.files);

    const built = spawnSync("uv", ["build", "--offline", "--out-dir", pythonOut], {
      cwd: kit,
      encoding: "utf8",
      env: { ...process.env, UV_CACHE_DIR: "/tmp/lockstep-uv-cache" },
    });
    expect(built.status, built.stderr).toBe(0);
    const archiveNames = readdirSync(pythonOut);
    const wheel = join(pythonOut, archiveNames.find((name) => name.endsWith(".whl"))!);
    const sdist = join(pythonOut, archiveNames.find((name) => name.endsWith(".tar.gz"))!);
    expect(wheel).toContain("0.1.0");
    expect(sdist).toContain("0.1.0");
    const inspect = spawnSync("python3", ["-c", [
      "import json,sys,tarfile,zipfile",
      "print(json.dumps({'wheel': sorted(zipfile.ZipFile(sys.argv[1]).namelist()), 'sdist': sorted(tarfile.open(sys.argv[2]).getnames())}))",
    ].join(";"), wheel, sdist], { cwd: kit, encoding: "utf8" });
    expect(inspect.status, inspect.stderr).toBe(0);
    const actual = JSON.parse(inspect.stdout) as { wheel: string[]; sdist: string[] };
    expect(actual.wheel).toEqual(manifest.python.wheelFiles);
    expect(actual.sdist).toEqual(manifest.python.sdistFiles);
  }, 30_000);
});
