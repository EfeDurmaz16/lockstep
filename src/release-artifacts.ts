import { createHash } from "node:crypto";
import { graphDigest } from "./graph/hash.js";
import { graphOfView } from "./graph/legacy.js";
import type { ApiIR } from "./ir.js";
import type { PackageNames } from "./package-artifacts.js";
import type { ReleaseManifest } from "./artifact-proof.js";
import type { GeneratorRef } from "./generator-identity.js";
import { parseArtifactManifestJson } from "./kit/manifest.js";
import { SURFACE_MANIFEST_V2_FILE } from "./surface/manifest.js";

/**
 * A kit record's file row, as publish, the artifact proof and the quality gate read it. The record itself
 * (artifact-manifest.json, format 2) is src/kit/manifest.ts; this module keeps release-manifest.json and
 * reads the record for those callers in the shape they were written against.
 */
export interface ArtifactManifestEntry {
  path: string;
  bytes: number;
  sha256: string;
}

/** The kit record as publish, the artifact proof and the quality gate read it, from either format. */
export interface ArtifactManifest {
  /** The record's own format: 2 now, 1 for a kit generated before contract 1. */
  format: 1 | 2;
  /** Hex of the graph digest (irFormat 2); a format 1 record without irFormat holds the legacy IR's hash. */
  irSha256: string;
  irFormat?: typeof IR_FORMAT;
  /** Both formats leave the record itself out of its file list. */
  self: "excluded";
  generator?: GeneratorRef;
  files: ArtifactManifestEntry[];
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * What a manifest's `irSha256` holds (design-pr3 G4.7, decision 7): 2 is the hex of the graph digest. A
 * manifest without `irFormat` is format 1, the SHA-256 of the legacy IR's canonical JSON, which needed one
 * string of the whole IR (1.1 GB on Stripe). Moving from 1 to 2 is a format migration: artifact-proof allows
 * it once under an unchanged version, with a notice.
 */
export const IR_FORMAT = 2 as const;

/**
 * `irSha256`: the graph digest of the graph behind a legacy view, as hex. It names what the API is: the
 * spec's text layout, file split and diagnostics do not change it (src/graph/hash.ts). A view with no graph
 * behind it (a hand-built IR) is up-converted first (graphOfView); graphDigest reads no source identity.
 */
export function irSha256Of(api: ApiIR): string {
  return graphDigest(graphOfView(api)).slice("sha256:".length);
}

function wheelDistribution(value: string): string {
  return value.replace(/[-_.]+/g, "_");
}

function sdistDistribution(value: string): string {
  return value.replace(/[-_.]+/g, "_");
}

const PORTABLE_PACKAGE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|pre|preview|rc)\.(0|[1-9]\d*))?$/;

export function isPortablePackageVersion(version: string): boolean {
  return PORTABLE_PACKAGE_VERSION.test(version);
}

/** Hatch/packaging normalizes common SemVer prereleases in archive paths.
 * Unknown prerelease labels and build metadata are rejected because guessing
 * their PEP 440 form would make an exact archive manifest untrustworthy. */
export function pythonArchiveVersion(version: string): string {
  const match = PORTABLE_PACKAGE_VERSION.exec(version);
  if (!match) throw new Error(`version ${version} has no supported deterministic Python archive form`);
  const base = `${match[1]}.${match[2]}.${match[3]}`;
  if (!match[4]) return base;
  const label = match[4] === "alpha" ? "a" : match[4] === "beta" ? "b" : "rc";
  return `${base}${label}${match[5]}`;
}

/** The kit's documents that ship in both packages (design-pr7 D9): the docs of every surface and what they include. */
function isShippedDoc(path: string): boolean {
  return path === "CLI.md" || path === "MCP.md" || path === "api.md" || path === "llms.txt" || path.startsWith("reference/") || path.startsWith("examples/");
}

/** The members of the npm package: src/emit/ts/package.ts NPM_FILES, as exact paths. */
function npmFiles(files: Record<string, string>): string[] {
  return Object.keys(files)
    .filter((path) =>
      path === "package.json"
      || path === "README.md"
      || path === "AGENTS.md"
      || path === "CHANGELOG.md"
      || path === "quickstart.mjs"
      || path === "tests/smoke.mjs"
      || path === "artifact-manifest.json"
      || path === "release-manifest.json"
      || path === SURFACE_MANIFEST_V2_FILE
      || isShippedDoc(path)
      || path.startsWith("dist/")
      || path.startsWith("bin/")
      || path.startsWith("agent/"),
    )
    .sort();
}

function pythonSources(files: Record<string, string>, names: PackageNames): string[] {
  const root = `src/${names.pythonPath.split("/")[0] ?? names.pythonPath}/`;
  return Object.keys(files).filter((path) => path.startsWith(root)).sort();
}

function wheelFiles(files: Record<string, string>, names: PackageNames, version: string): string[] {
  const distInfo = `${wheelDistribution(names.pythonDistribution)}-${pythonArchiveVersion(version)}.dist-info`;
  return [
    ...pythonSources(files, names).map((path) => path.slice("src/".length)),
    `${distInfo}/METADATA`,
    `${distInfo}/RECORD`,
    `${distInfo}/WHEEL`,
  ].sort();
}

function sdistFiles(files: Record<string, string>, names: PackageNames, version: string): string[] {
  const root = `${sdistDistribution(names.pythonDistribution)}-${pythonArchiveVersion(version)}`;
  const included = Object.keys(files).filter((path) =>
    path === "README.md"
    || path === "CHANGELOG.md"
    || path === "pyproject.toml"
    || path === "quickstart.py"
    || path === "quickstart_async.py"
    || path === "tests/smoke.py"
    || path === "tests/typecheck.py"
    || path === "artifact-manifest.json"
    || path === "release-manifest.json"
    || path === SURFACE_MANIFEST_V2_FILE
    || isShippedDoc(path)
    || path.startsWith(`src/${names.pythonPath.split("/")[0] ?? names.pythonPath}/`),
  );
  return [...included.map((path) => `${root}/${path}`), `${root}/PKG-INFO`].sort();
}

/** Digest of every generated file except the two manifests. The IR hash binds
 * the model; this binds the bytes, so a polish or overlay change cannot ship
 * under a version whose bytes were already published. */
export function generatedFilesSha256(files: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const path of Object.keys(files).filter((path) => path !== "artifact-manifest.json" && path !== "release-manifest.json").sort()) {
    hash.update(path).update("\0").update(sha256(files[path] ?? "")).update("\n");
  }
  return hash.digest("hex");
}

/** Build the exact package member contract before either archive exists. Paths
 * are derived only from the IR-derived file map and package identity. */
export function renderReleaseManifest(
  api: ApiIR,
  files: Record<string, string>,
  names: PackageNames,
  version: string,
): string {
  const manifest: ReleaseManifest = {
    format: 1,
    version,
    irSha256: irSha256Of(api),
    irFormat: IR_FORMAT,
    generatedSha256: generatedFilesSha256(files),
    npm: { name: names.npm, bin: names.npmBin, files: npmFiles(files) },
    python: {
      distribution: names.pythonDistribution,
      import: names.pythonImport,
      wheelFiles: wheelFiles(files, names, version),
      sdistFiles: sdistFiles(files, names, version),
    },
    quickstarts: {
      typescript: "quickstart.mjs",
      pythonSync: "quickstart.py",
      pythonAsync: "quickstart_async.py",
    },
    smokeTests: { typescript: "tests/smoke.mjs", python: "tests/smoke.py" },
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Kept for src/legacy-emit/kit.ts, whose last group still names artifact-manifest.json: it returns an empty
 * placeholder, and generateKit (src/kit/generate.ts) puts the format 2 record from src/kit/manifest.ts in its
 * place, so the kit is not hashed twice. Delete it with that call.
 */
export function renderArtifactManifest(_api: ApiIR, _files: Record<string, string>, _generator?: { name: string; version: string; action?: string }): string {
  return "";
}

/** Read a kit record (either format) in the shape publish, the artifact proof and the quality gate use. */
export function parseArtifactManifest(raw: unknown): ArtifactManifest {
  const { manifest, from, legacy } = parseArtifactManifestJson(raw);
  const irFormat = from === 2 ? IR_FORMAT : legacy?.irFormat;
  return {
    format: from,
    irSha256: manifest.graph.slice("sha256:".length),
    ...(irFormat === IR_FORMAT ? { irFormat: IR_FORMAT } : {}),
    self: "excluded",
    ...(from === 2 || manifest.generator.version !== "unknown" ? { generator: manifest.generator } : {}),
    files: manifest.files.map((file) => ({ path: file.path, bytes: file.bytes, sha256: file.sha256 })),
  };
}
