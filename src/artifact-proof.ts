import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { ARTIFACT_NODE_VERSION, ARTIFACT_NPM_VERSION, ARTIFACT_PYTHON_BUILD_VERSION } from "./artifact-toolchain.js";
import { parseNpmPackJson } from "./npm-pack.js";
import type { ToolchainMode } from "./toolchain.js";
import type { ApiIR } from "./ir.js";
import { generateKit, kitFiles } from "./kit/generate.js";
import { projectLoadOptions, resolveInputs, type GenerationInputs } from "./kit/inputs.js";
import { ARTIFACT_MANIFEST_FILE, readArtifactManifest } from "./kit/manifest.js";
import { treeOfFiles } from "./kit/tree.js";
import { kitIdentity } from "./client/identity.js";
import { clientConfigOf } from "./client/plan.js";
import { readGraph, GRAPH_FILE } from "./graph/serialize.js";
import type { ProjectConfig, PublishConfig } from "./project.js";
import { redactString } from "./redact.js";
import { IR_FORMAT, irSha256Of, parseArtifactManifest } from "./release-artifacts.js";
import { graphOfView, legacyApi, toLegacyIr } from "./graph/legacy.js";
import { loadProjectFile } from "./project.js";
import { atomicWriteGenerated, ensureSafeDirectory, readRegularFile, writeImmutableGenerated } from "./safe-write.js";

export const ARTIFACT_CHECK_IDS = [
  "release.manifest",
  "release.artifact-manifest",
  "release.version",
  "release.changelog",
  "release.ir-version",
  "npm.pack.contents",
  "npm.consumer.esm",
  "npm.consumer.cjs",
  "npm.consumer.types",
  "npm.bin.smoke",
  "npm.mcp.smoke",
  "python.wheel.contents",
  "python.sdist.contents",
  "python.wheel.install.import",
  "python.wheel.pytyped",
  "python.wheel.pyright",
  "python.sdist.install.import",
  "python.sdist.pytyped",
  "python.sdist.pyright",
  "quickstart.typescript",
  "quickstart.python.sync",
  "quickstart.python.async",
  "tests.generated.typescript",
  "tests.generated.python",
  "release.artifacts",
] as const;

/** The installed package's Lockstep-owned public surface must be complete.
 * Third-party types deliberately present in signatures, such as httpx.Response
 * and Pydantic models, remain consumer-checked but are not scored as our code. */
export const MINIMUM_PYRIGHT_COMPLETENESS = 1;

export type ArtifactCheckId = (typeof ARTIFACT_CHECK_IDS)[number];

export interface ArtifactProofCheck {
  id: ArtifactCheckId;
  status: "passed" | "failed";
  evidence: string;
}

export interface ArtifactProofReport {
  format: 1;
  ok: boolean;
  package: { npm: string; pypi: string; version: string };
  checks: ArtifactProofCheck[];
  artifacts?: {
    npmTarball: string;
    pythonWheel: string;
    pythonSdist: string;
    sha256: Record<string, string>;
  };
}

export interface ReleaseManifest {
  format: 1;
  version: string;
  irSha256: string;
  /** What `irSha256` hashes: 2 is the graph digest; absent means format 1, the legacy IR's canonical JSON (release-artifacts.ts IR_FORMAT). */
  irFormat?: typeof IR_FORMAT;
  /** SHA-256 over every generated file except the manifests. */
  generatedSha256: string;
  npm: { name: string; bin: string; files: string[] };
  python: { distribution: string; import: string; wheelFiles: string[]; sdistFiles: string[] };
  quickstarts: { typescript: string; pythonSync: string; pythonAsync: string };
  smokeTests: { typescript: string; python: string };
}

export interface ArtifactCommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export type ArtifactCommandRunner = (
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => ArtifactCommandResult;

export interface ArtifactProofOptions {
  publish?: PublishConfig;
  releaseRef?: string;
  previousManifestPath?: string;
  initialRelease?: boolean;
  runner?: ArtifactCommandRunner;
  keepTemp?: boolean;
  /** Defaults to <kit>/release. Set false only for read-only diagnostics. */
  releaseDir?: string | false;
  /** pinned (default) demands the exact release toolchain so archive bytes
   * reproduce. local proves archive contents on any toolchain and says the
   * bytes are not reproducible; publish uses it only for dry runs. */
  toolchain?: ToolchainMode;
  /** Defaults to process.version. */
  nodeVersion?: string;
}

const SHA256 = /^[a-f0-9]{64}$/;
const runtimeRequire = createRequire(import.meta.url);

export function resolveArtifactTool(tool: "typescript" | "pyright"): string {
  return runtimeRequire.resolve(tool === "typescript" ? "typescript/bin/tsc" : "pyright");
}

function defaultRunner(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }): ArtifactCommandResult {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.error ? result.error.message : (result.stderr ?? ""),
  };
}

function credentialFreeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, SOURCE_DATE_EPOCH: "946684800" };
  for (const key of [
    "NODE_AUTH_TOKEN", "NPM_TOKEN", "NPM_CONFIG_TOKEN", "TWINE_PASSWORD", "TWINE_USERNAME",
    "PYPI_API_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
  ]) delete env[key];
  return env;
}

function runOrThrow(
  runner: ArtifactCommandRunner,
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): ArtifactCommandResult {
  const result = runner(command, args, { cwd, env });
  if (result.status !== 0) {
    const raw = (result.stderr.trim() || result.stdout.trim());
    const sanitized = redactString(raw)
      .replace(/(https?:\/\/)[^@\s/]+@/gi, "$1[REDACTED]@")
      .replace(/((?:authorization|password|secret|token|api[_-]?key)\s*[=:]\s*)\S+/gi, "$1[REDACTED]")
      .replace(/\u001b\[[0-9;]*m/g, "")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
    const context = sanitized.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-6)
      .map((line) => line.slice(0, 240)).join(" | ").slice(0, 1200);
    const hint = /No module named (?:build|hatchling)/i.test(raw)
      ? `install the pinned Python build prerequisite (build==${ARTIFACT_PYTHON_BUILD_VERSION})`
      : /npm.*(?:cache|_cacache)|cache folder.*(?:permission|root-owned)|EACCES|EPERM/i.test(raw)
        ? "set npm_config_cache to a writable isolated directory"
        : undefined;
    throw new Error([
      `${basename(command)} exited ${result.status}`,
      ...(context ? [context] : []),
      ...(hint ? [`hint: ${hint}`] : []),
    ].join(": "));
  }
  return result;
}

function sortedUnique(values: string[], label: string): string[] {
  const sorted = [...values].sort();
  if (new Set(values).size !== values.length) throw new Error(`${label} contains duplicate paths`);
  if (JSON.stringify(sorted) !== JSON.stringify(values)) throw new Error(`${label} must be sorted`);
  for (const value of values) {
    if (!value || isAbsolute(value) || value.split(/[\\/]/).includes("..") || value.includes("\\")) {
      throw new Error(`${label} contains unsafe path ${JSON.stringify(value)}`);
    }
  }
  return sorted;
}

function stringField(rec: Record<string, unknown>, key: string, label: string): string {
  const value = rec[key];
  if (typeof value !== "string" || !value) throw new Error(`${label}.${key} must be a non-empty string`);
  return value;
}

function recordField(rec: Record<string, unknown>, key: string, label: string): Record<string, unknown> {
  const value = rec[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label}.${key} must be an object`);
  return value as Record<string, unknown>;
}

function stringArrayField(rec: Record<string, unknown>, key: string, label: string): string[] {
  const value = rec[key];
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new Error(`${label}.${key} must be a string array`);
  }
  return sortedUnique(value as string[], `${label}.${key}`);
}

export function parseReleaseManifest(raw: unknown): ReleaseManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("release manifest must be an object");
  const rec = raw as Record<string, unknown>;
  if (rec.format !== 1) throw new Error("release manifest format must be 1");
  const npm = recordField(rec, "npm", "release manifest");
  const python = recordField(rec, "python", "release manifest");
  const quickstarts = recordField(rec, "quickstarts", "release manifest");
  const smokeTests = recordField(rec, "smokeTests", "release manifest");
  if (rec.irFormat !== undefined && rec.irFormat !== IR_FORMAT) throw new Error(`release manifest irFormat must be ${IR_FORMAT} or absent`);
  const manifest: ReleaseManifest = {
    format: 1,
    version: stringField(rec, "version", "release manifest"),
    irSha256: stringField(rec, "irSha256", "release manifest"),
    ...(rec.irFormat === IR_FORMAT ? { irFormat: IR_FORMAT } : {}),
    generatedSha256: stringField(rec, "generatedSha256", "release manifest"),
    npm: {
      name: stringField(npm, "name", "release manifest.npm"),
      bin: stringField(npm, "bin", "release manifest.npm"),
      files: stringArrayField(npm, "files", "release manifest.npm"),
    },
    python: {
      distribution: stringField(python, "distribution", "release manifest.python"),
      import: stringField(python, "import", "release manifest.python"),
      wheelFiles: stringArrayField(python, "wheelFiles", "release manifest.python"),
      sdistFiles: stringArrayField(python, "sdistFiles", "release manifest.python"),
    },
    quickstarts: {
      typescript: stringField(quickstarts, "typescript", "release manifest.quickstarts"),
      pythonSync: stringField(quickstarts, "pythonSync", "release manifest.quickstarts"),
      pythonAsync: stringField(quickstarts, "pythonAsync", "release manifest.quickstarts"),
    },
    smokeTests: {
      typescript: stringField(smokeTests, "typescript", "release manifest.smokeTests"),
      python: stringField(smokeTests, "python", "release manifest.smokeTests"),
    },
  };
  if (!SHA256.test(manifest.irSha256)) throw new Error("release manifest irSha256 must be lowercase SHA-256");
  if (!SHA256.test(manifest.generatedSha256)) throw new Error("release manifest generatedSha256 must be lowercase SHA-256");
  for (const [label, path] of [
    ...Object.entries(manifest.quickstarts).map(([key, value]) => [`quickstarts.${key}`, value] as const),
    ...Object.entries(manifest.smokeTests).map(([key, value]) => [`smokeTests.${key}`, value] as const),
  ]) {
    sortedUnique([path], `release manifest ${label}`);
  }
  return manifest;
}

export function proveReleaseIrVersion(
  current: ReleaseManifest,
  previous: ReleaseManifest | undefined,
  initialRelease: boolean,
): string {
  if (initialRelease && previous) throw new Error("choose either initial release or a previous release manifest");
  if (initialRelease) return `${current.version} explicitly declared as the initial release`;
  if (!previous) throw new Error("release IR proof requires a previous manifest or explicit initial release");
  const migration = irFormatMigration(previous, current);
  if (migration) return migration;
  if (previous.version === current.version && previous.irSha256 !== current.irSha256) {
    throw new Error("changed IR cannot reuse the same SDK version");
  }
  if (previous.version === current.version && previous.generatedSha256 !== current.generatedSha256) {
    throw new Error("changed generated bytes cannot reuse the same SDK version");
  }
  return previous.version === current.version
    ? `${current.version} keeps IR ${current.irSha256} and generated bytes ${current.generatedSha256}`
    : `${previous.version} to ${current.version} permits IR change`;
}

/** The changelog line a kit adds for the IR hash format migration (design-pr3 decision 7). */
export const IR_FORMAT_CHANGELOG_LINE = "- The release manifests' irSha256 is now the graph digest (irFormat 2). The API and the version are unchanged.";

/**
 * The one change the same-version rule lets through, once (design-pr3 decision 7): a previous manifest of IR
 * hash format 1 (no `irFormat`) and a current one of format 2 under the same version. The two hashes are
 * different functions, so a changed hash says nothing about the API, and the generated bytes that print the
 * hash (MAINTAINING.md, the manifests) change with it. Returns the notice, or undefined when the rule does
 * not apply.
 */
export function irFormatMigration(previous: Pick<ReleaseManifest, "version" | "irSha256" | "irFormat">, current: Pick<ReleaseManifest, "version" | "irSha256" | "irFormat">): string | undefined {
  if (previous.version !== current.version || previous.irFormat !== undefined || current.irFormat !== IR_FORMAT) return undefined;
  return `${current.version}: IR hash format migration (irSha256 ${previous.irSha256} was format 1, ${current.irSha256} is irFormat ${IR_FORMAT}, the graph digest); allowed once under the same version. Add this changelog line under ${current.version}: ${IR_FORMAT_CHANGELOG_LINE}`;
}

/**
 * The project a kit was generated with, as far as the kit itself says it: its own lockstep.yaml, plus each release
 * fact the manifests and package files record that the project would not give by itself (the version, the npm bin,
 * the Python import name, the license, the repository, npm access) and the Python floor pyproject.toml declares.
 * A fact the kit's project already gives is not added, so a kit that is its own project proves from that project
 * as it is. The registry names stay what the kit's lockstep.yaml declares, so the docs install from a registry
 * exactly when the kit says so.
 */
function proofProject(dir: string, release: ReleaseManifest, api: ApiIR): ProjectConfig {
  const pkg = readJson(join(dir, "package.json")) as {
    license?: unknown;
    repository?: unknown;
    publishConfig?: { access?: unknown };
  };
  const repository = typeof pkg.repository === "string"
    ? pkg.repository
    : pkg.repository && typeof pkg.repository === "object" && !Array.isArray(pkg.repository)
      ? (pkg.repository as { url?: unknown }).url
      : undefined;
  const pyproject = readRegularFile(join(dir, "pyproject.toml"), "pyproject.toml authority").toString("utf8");
  const pythonFloor = /^requires-python\s*=\s*">=(\d+\.\d+)"/m.exec(pyproject)?.[1];
  readRegularFile(join(dir, "lockstep.yaml"), "lockstep.yaml authority");
  const project = loadProjectFile(join(dir, "lockstep.yaml"));
  const declared = project.publish;
  // What the kit's own project gives without the release facts.
  const derived = kitIdentity(graphOfView(api), clientConfigOf(project).identity);
  const access: "public" | "restricted" | undefined = pkg.publishConfig?.access === "public" || pkg.publishConfig?.access === "restricted" ? pkg.publishConfig.access : undefined;
  const npm = {
    ...declared?.npm,
    ...(release.npm.bin !== derived.bins.cli ? { bin: release.npm.bin } : {}),
    ...(access && access !== declared?.npm?.access ? { access } : {}),
  };
  const pypi = { ...declared?.pypi, ...(release.python.import !== derived.packages.pyImport ? { import: release.python.import } : {}) };
  const added = {
    ...(release.version !== derived.version ? { version: release.version } : {}),
    ...(typeof pkg.license === "string" && pkg.license !== declared?.license ? { license: pkg.license } : {}),
    ...(typeof repository === "string" && repository !== declared?.repository ? { repository } : {}),
    ...(Object.keys(npm).length && (npm.bin !== declared?.npm?.bin || npm.access !== declared?.npm?.access) ? { npm } : {}),
    ...(Object.keys(pypi).length && pypi.import !== declared?.pypi?.import ? { pypi } : {}),
  };
  const publish: PublishConfig | undefined = Object.keys(added).length ? { ...declared, ...added } : declared;
  return {
    ...project,
    ...(publish ? { publish } : {}),
    ...(pythonFloor && pythonFloor !== project.pythonFloor ? { pythonFloor } : {}),
  };
}

/**
 * The generation inputs of the publish proof for a kit: resolveInputs over the kit folder (its lock, changelog,
 * action pin and project file) with the project proofProject reads back and the kit's stored spec copy, so the
 * proof regenerates the way generate did.
 */
export function proofInputs(dir: string, release: ReleaseManifest, api: ApiIR = committedIrAuthority(dir, release)): GenerationInputs {
  const sourceName = existsSync(join(dir, "schema.graphql")) ? "schema.graphql" : "openapi.yaml";
  const specPath = join(dir, sourceName);
  return resolveInputs(dir, {
    cwd: dir,
    project: proofProject(dir, release, api),
    specOverride: specPath,
    // The kit preserves the input text under the name generate chose for it.
    specText: readRegularFile(specPath, `${sourceName} authority`).toString("utf8"),
    version: release.version,
    // The proof asks whether these bytes are what generation writes; the generator the record names is part of the bytes.
    ...recordedGenerator(dir),
  });
}

/** The generator a kit's format 2 record names, so the regenerated record can equal it byte for byte. */
function recordedGenerator(dir: string): { generator?: NonNullable<GenerationInputs["generator"]> } {
  let text: string;
  try {
    text = readRegularFile(join(dir, ARTIFACT_MANIFEST_FILE), "artifact manifest").toString("utf8");
  } catch {
    return {};
  }
  const read = readArtifactManifest(treeOfFiles({ [ARTIFACT_MANIFEST_FILE]: text }));
  return read.ok && read.from === 2 ? { generator: read.manifest.generator } : {};
}

/**
 * The committed IR authority whose hash the release manifest names (design-pr3 G4.7, G4.8). A kit's `irSha256` is
 * the graph digest of the spec it was generated from, so the kit's own spec copy (openapi.yaml or
 * schema.graphql), read the way a bare regenerate from the kit folder reads it (the kit's lockstep.yaml
 * overlay, webhook signature and GraphQL name), is the authority. When that copy does not hash to the manifest
 * (a kit generated from a hand-built IR, an overlay or sibling files outside the kit), the kit's graph.ndjson is,
 * read through readGraph; an older kit's ir.json last. Neither matching is an error.
 */
function committedIrAuthority(dir: string, release: ReleaseManifest): ApiIR {
  const sourceName = existsSync(join(dir, "schema.graphql")) ? "schema.graphql" : "openapi.yaml";
  const specPath = join(dir, sourceName);
  if (existsSync(specPath)) {
    const text = readRegularFile(specPath, `${sourceName} authority`).toString("utf8");
    try {
      readRegularFile(join(dir, "lockstep.yaml"), "lockstep.yaml authority");
      const project = loadProjectFile(join(dir, "lockstep.yaml"));
      const api = legacyApi(specPath, {
        text,
        ...projectLoadOptions(project),
        ...(sourceName === "schema.graphql" && project.name ? { graphqlName: project.name } : {}),
      });
      if (irSha256Of(api) === release.irSha256) return api;
    } catch {
      // A stored copy that no longer loads is not the authority; the committed graph may be.
    }
  }
  for (const name of [GRAPH_FILE, "ir.json"]) {
    if (!existsSync(join(dir, name))) continue;
    let api: ApiIR;
    try {
      api = toLegacyIr(readGraph(readRegularFile(join(dir, name), `${name} authority`).toString("utf8")));
    } catch {
      // A graph file whose bytes do not match its own end record, or that does not parse, is no authority.
      continue;
    }
    if (irSha256Of(api) === release.irSha256) return api;
  }
  throw new Error("committed IR hash disagrees with release manifest");
}

/** Verify the manifest against a second, deterministic generation from the
 * committed IR and lock authority. Merely replaying rows chosen by the
 * manifest would let a deleted file disappear together with its row. */
export function proveArtifactManifest(dir: string, release: ReleaseManifest): string {
  const artifact = parseArtifactManifest(readJson(join(dir, "artifact-manifest.json")));
  if (artifact.irSha256 !== release.irSha256) throw new Error("artifact and release manifest IR hashes disagree");
  if ((artifact.irFormat ?? 1) !== (release.irFormat ?? 1)) throw new Error("artifact and release manifest IR hash formats disagree");
  if (release.irFormat !== IR_FORMAT) throw new Error(`release manifest IR hash is format 1; regenerate the kit for irFormat ${IR_FORMAT}`);
  const api = committedIrAuthority(dir, release);
  const regenerated = kitFiles(generateKit(graphOfView(api), proofInputs(dir, release, api), { view: api }));
  const regeneratedManifest = regenerated["artifact-manifest.json"];
  if (!regeneratedManifest) throw new Error("independent generation emitted no artifact manifest");
  const expected = parseArtifactManifest(JSON.parse(regeneratedManifest));
  const expectedPaths = expected.files.map((entry) => entry.path);
  const declaredPaths = artifact.files.map((entry) => entry.path);
  const missing = expectedPaths.filter((path) => !declaredPaths.includes(path));
  const extra = declaredPaths.filter((path) => !expectedPaths.includes(path));
  if (missing.length || extra.length) {
    throw new Error(`artifact manifest file set differs from regenerated IR: ${missing.length} missing, ${extra.length} extra`);
  }
  for (let index = 0; index < expected.files.length; index += 1) {
    const expectedEntry = expected.files[index];
    const declaredEntry = artifact.files[index];
    if (!expectedEntry || !declaredEntry) throw new Error("artifact manifest entry count differs from regenerated IR");
    if (
      declaredEntry.path !== expectedEntry.path
      || declaredEntry.bytes !== expectedEntry.bytes
      || declaredEntry.sha256 !== expectedEntry.sha256
    ) {
      throw new Error(`artifact manifest content authority differs from regenerated IR at ${expectedEntry.path}`);
    }
  }
  // The manifest ships inside every archive, so its exact bytes are bound too,
  // not only the rows this parser recognizes.
  if (readRegularFile(join(dir, "artifact-manifest.json"), "artifact-manifest.json authority").toString("utf8") !== regeneratedManifest) {
    throw new Error("artifact manifest bytes differ from regenerated IR");
  }
  for (const entry of artifact.files) {
    const bytes = readRegularFile(join(dir, entry.path), `generated file ${entry.path}`);
    if (bytes.byteLength !== entry.bytes) throw new Error(`${entry.path} byte count differs from artifact manifest`);
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash !== entry.sha256) throw new Error(`${entry.path} hash differs from artifact manifest`);
  }
  return `${artifact.files.length} generated file hashes agree for IR ${artifact.irSha256}`;
}

function readJson(path: string): unknown {
  return JSON.parse(readRegularFile(path, `${basename(path)} authority`).toString("utf8"));
}

function parsePyproject(text: string): { name?: string; version?: string } {
  return {
    name: /^name\s*=\s*"([^"]+)"/m.exec(text)?.[1],
    version: /^version\s*=\s*"([^"]+)"/m.exec(text)?.[1],
  };
}

function exactContents(actual: string[], expected: string[], label: string): string {
  const a = [...actual].sort();
  const e = [...expected].sort();
  const missing = e.filter((path) => !a.includes(path));
  const extra = a.filter((path) => !e.includes(path));
  if (a.length !== e.length || missing.length || extra.length) {
    throw new Error(`${label} differs: ${missing.length} missing, ${extra.length} extra, ${a.length} actual versus ${e.length} expected`);
  }
  return `${a.length} exact files`;
}

function finalNpmArchiveContents(
  runner: ArtifactCommandRunner,
  archive: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): string[] {
  const source = [
    "import json,sys,tarfile",
    "with tarfile.open(sys.argv[1], 'r:gz') as archive:",
    " members=archive.getmembers()",
    " if any(not member.isfile() for member in members): raise SystemExit('final npm archive contains a non-file member')",
    " names=[member.name for member in members]",
    " if any(not name.startswith('package/') for name in names): raise SystemExit('final npm archive contains an unscoped member')",
    " print(json.dumps([name[len('package/'):] for name in names],separators=(',',':')))",
  ].join("\n");
  const stdout = runOrThrow(runner, "python3", ["-c", source, archive], cwd, env).stdout;
  const parsed = JSON.parse(stdout) as unknown;
  if (!Array.isArray(parsed) || parsed.some((path) => typeof path !== "string")) {
    throw new Error("final npm archive listing is invalid");
  }
  return parsed as string[];
}

function parsePack(stdout: string): { filename: string; files: string[] } {
  const { filename, files } = parseNpmPackJson(stdout);
  return { filename, files };
}

export function provePyright(stdout: string): string {
  const parsed = JSON.parse(stdout) as {
    summary?: { errorCount?: unknown };
    typeCompleteness?: { completenessScore?: unknown };
  };
  if (parsed.summary?.errorCount !== 0) throw new Error(`Pyright reported ${String(parsed.summary?.errorCount ?? "unknown")} errors`);
  const score = parsed.typeCompleteness?.completenessScore;
  if (typeof score !== "number" || !Number.isFinite(score) || score < MINIMUM_PYRIGHT_COMPLETENESS) {
    throw new Error(`Pyright completeness is ${String(score ?? "unknown")}, expected at least ${MINIMUM_PYRIGHT_COMPLETENESS}`);
  }
  return `Pyright completeness ${score} with 0 errors`;
}

export function provePyrightConsumer(stdout: string): string {
  const parsed = JSON.parse(stdout) as {
    summary?: { filesAnalyzed?: unknown; errorCount?: unknown; warningCount?: unknown; informationCount?: unknown };
  };
  if (typeof parsed.summary?.filesAnalyzed !== "number" || parsed.summary.filesAnalyzed < 1) {
    throw new Error("Pyright consumer analyzed no files");
  }
  const counts = [parsed.summary?.errorCount, parsed.summary?.warningCount, parsed.summary?.informationCount];
  if (counts.some((count) => count !== 0)) {
    throw new Error(`Pyright consumer reported ${counts.map((count) => String(count ?? "unknown")).join("/")} error/warning/information diagnostics`);
  }
  return `strict installed consumer has 0 diagnostics across ${parsed.summary.filesAnalyzed} file`;
}

function pythonExecutable(venv: string): string {
  return process.platform === "win32" ? join(venv, "Scripts", "python.exe") : join(venv, "bin", "python");
}

function pythonToolEnv(base: NodeJS.ProcessEnv, venv: string): NodeJS.ProcessEnv {
  const bin = dirname(pythonExecutable(venv));
  return { ...base, VIRTUAL_ENV: venv, PATH: [bin, base.PATH].filter(Boolean).join(delimiter) };
}

export function runArtifactProof(dir: string, options: ArtifactProofOptions = {}): ArtifactProofReport {
  const runner = options.runner ?? defaultRunner;
  const env = credentialFreeEnv();
  const temp = mkdtempSync(join(tmpdir(), "lockstep-artifact-proof-"));
  const checks: ArtifactProofCheck[] = [];
  let manifest: ReleaseManifest | undefined;
  let npmPack: { filename: string; files: string[] } | undefined;
  let wheel = "";
  let sdist = "";
  let venv = "";
  let sdistVenv = "";
  let materialized: ArtifactProofReport["artifacts"];

  const report = (): ArtifactProofReport => {
    const fallback = manifest ?? {
      version: "?",
      npm: { name: "?" },
      python: { distribution: "?" },
    };
    return {
      format: 1,
      ok: checks.length === ARTIFACT_CHECK_IDS.length && checks.every((check) => check.status === "passed"),
      package: { npm: fallback.npm.name, pypi: fallback.python.distribution, version: fallback.version },
      checks,
      ...(materialized ? { artifacts: materialized } : {}),
    };
  };

  const prove = (id: ArtifactCheckId, fn: () => string): void => {
    try {
      checks.push({ id, status: "passed", evidence: fn() });
    } catch (error) {
      checks.push({ id, status: "failed", evidence: error instanceof Error ? error.message : String(error) });
    }
  };

  try {
    prove("release.manifest", () => {
      manifest = parseReleaseManifest(readJson(join(dir, "release-manifest.json")));
      return `format 1, IR ${manifest.irSha256}`;
    });
    const requireManifest = (): ReleaseManifest => {
      if (!manifest) throw new Error("release manifest unavailable");
      return manifest;
    };

    prove("release.artifact-manifest", () => proveArtifactManifest(dir, requireManifest()));

    prove("release.version", () => {
      const expected = requireManifest();
      const pkg = readJson(join(dir, "package.json")) as {
        name?: unknown;
        version?: unknown;
        repository?: unknown;
        bin?: unknown;
        publishConfig?: { access?: unknown };
      };
      const py = parsePyproject(readFileSync(join(dir, "pyproject.toml"), "utf8"));
      const releaseRef = options.releaseRef ?? process.env.LOCKSTEP_RELEASE_REF;
      if (typeof pkg.name !== "string" || typeof pkg.version !== "string" || !py.name || !py.version) {
        throw new Error("npm and Python package manifests need explicit names and versions");
      }
      if (pkg.name !== expected.npm.name || py.name !== expected.python.distribution) {
        throw new Error("npm, Python, and release manifest package names disagree");
      }
      const values = [pkg.version, py.version, options.publish?.version].filter((value) => value !== undefined);
      if (values.some((value) => value !== expected.version)) throw new Error("npm, Python, config, and release manifest versions disagree");
      if (releaseRef && releaseRef !== `v${expected.version}`) throw new Error(`release tag ${releaseRef} does not equal v${expected.version}`);
      if (options.publish?.npm?.name && options.publish.npm.name !== pkg.name) throw new Error("publish.npm.name disagrees with package.json");
      if (options.publish?.pypi?.distribution && options.publish.pypi.distribution !== py.name) throw new Error("publish.pypi.distribution disagrees with pyproject.toml");
      if (options.publish?.pypi?.import && options.publish.pypi.import !== expected.python.import) throw new Error("publish.pypi.import disagrees with release manifest");
      if (options.publish?.npm?.bin) {
        const bin = pkg.bin && typeof pkg.bin === "object" && !Array.isArray(pkg.bin) ? (pkg.bin as Record<string, unknown>) : {};
        if (!(options.publish.npm.bin in bin) || expected.npm.bin !== options.publish.npm.bin) throw new Error("publish.npm.bin disagrees with package.json");
      }
      if (options.publish?.npm?.access && pkg.publishConfig?.access !== options.publish.npm.access) throw new Error("publish.npm.access disagrees with package.json");
      if (options.publish?.repository) {
        const repository = typeof pkg.repository === "string"
          ? pkg.repository
          : pkg.repository && typeof pkg.repository === "object" && !Array.isArray(pkg.repository)
            ? (pkg.repository as { url?: unknown }).url
            : undefined;
        if (repository !== options.publish.repository) throw new Error("publish.repository disagrees with package.json");
      }
      return `${expected.version} agrees across manifests${releaseRef ? " and tag" : ""}`;
    });
    prove("release.changelog", () => {
      const version = requireManifest().version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const text = readFileSync(join(dir, "CHANGELOG.md"), "utf8");
      if (!new RegExp(`^## \\[(?:${version})\\](?:\\s|$)|^## ${version}(?:\\s|$)`, "m").test(text)) {
        throw new Error(`CHANGELOG.md has no ${requireManifest().version} release heading`);
      }
      return `CHANGELOG.md names ${requireManifest().version}`;
    });
    prove("release.ir-version", () => {
      const expected = requireManifest();
      if (options.initialRelease && options.previousManifestPath) {
        throw new Error("choose either initial release or a previous release manifest");
      }
      const previous = options.previousManifestPath ? parseReleaseManifest(readJson(options.previousManifestPath)) : undefined;
      return proveReleaseIrVersion(expected, previous, Boolean(options.initialRelease));
    });

    // Integrity authority is a preflight, not one best-effort check among
    // package commands. A failure here must not execute npm, Python, or any
    // generated code from the untrusted kit.
    if (checks.some((check) => check.status === "failed")) return report();

    prove("npm.pack.contents", () => {
      const expected = requireManifest();
      const pinned = (options.toolchain ?? "pinned") === "pinned";
      const nodeVersion = `v${(options.nodeVersion ?? process.version).replace(/^v/, "")}`;
      if (pinned && nodeVersion !== `v${ARTIFACT_NODE_VERSION}`) {
        throw new Error(`Node ${ARTIFACT_NODE_VERSION} is required for byte-reproducible tarballs, found ${nodeVersion}`);
      }
      const npmVersion = runOrThrow(runner, "npm", ["--version"], dir, env).stdout.trim();
      if (pinned && npmVersion !== ARTIFACT_NPM_VERSION) {
        throw new Error(`npm ${ARTIFACT_NPM_VERSION} is required for byte-reproducible tarballs, found ${npmVersion || "unknown"}`);
      }
      const out = join(temp, "npm-pack");
      mkdirSync(out, { recursive: true });
      const result = runOrThrow(runner, "npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", out], dir, env);
      npmPack = parsePack(result.stdout);
      const tarball = join(out, npmPack.filename);
      runOrThrow(runner, process.execPath, [join(dir, "ci", "canonicalize-npm.mjs"), tarball], dir, env);
      const precursor = exactContents(npmPack.files, expected.npm.files, "npm pack precursor");
      const final = exactContents(finalNpmArchiveContents(runner, tarball, dir, env), expected.npm.files, "final npm tarball");
      return pinned
        ? `${precursor}; ${final}; Node ${ARTIFACT_NODE_VERSION}, npm ${npmVersion}`
        : `${precursor}; ${final}; local toolchain Node ${nodeVersion}, npm ${npmVersion}: contents proved, bytes not reproducible`;
    });

    const consumer = join(temp, "npm-consumer");
    const installNpm = (): ReleaseManifest => {
      const expected = requireManifest();
      if (!npmPack) throw new Error("proved npm tarball unavailable");
      const tarball = join(temp, "npm-pack", npmPack.filename);
      mkdirSync(consumer, { recursive: true });
      runOrThrow(runner, "npm", ["init", "--yes"], consumer, env);
      runOrThrow(runner, "npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball], consumer, env);
      return expected;
    };
    let installedNpm: ReleaseManifest | undefined;
    const requireNpmConsumer = (): ReleaseManifest => {
      installedNpm ??= installNpm();
      return installedNpm;
    };
    prove("npm.consumer.esm", () => {
      const expected = requireNpmConsumer();
      runOrThrow(runner, "node", ["--input-type=module", "--eval", `import * as sdk from ${JSON.stringify(expected.npm.name)}; if (!Object.keys(sdk).length) throw new Error("no exports")`], consumer, env);
      return `fresh ESM import ${expected.npm.name}`;
    });
    prove("npm.consumer.cjs", () => {
      const expected = requireNpmConsumer();
      runOrThrow(runner, "node", ["--eval", `const sdk = require(${JSON.stringify(expected.npm.name)}); if (!Object.keys(sdk).length) throw new Error("no exports")`], consumer, env);
      return `fresh CommonJS require ${expected.npm.name}`;
    });
    prove("npm.consumer.types", () => {
      const expected = requireNpmConsumer();
      writeFileSync(join(consumer, "consumer.mts"), `import * as sdk from ${JSON.stringify(expected.npm.name)};\nvoid sdk;\n`);
      writeFileSync(join(consumer, "consumer.cts"), `import sdk = require(${JSON.stringify(expected.npm.name)});\nvoid sdk;\n`);
      const tsc = resolveArtifactTool("typescript");
      runOrThrow(runner, process.execPath, [tsc, "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", "--target", "ES2022", join(consumer, "consumer.mts"), join(consumer, "consumer.cts")], consumer, env);
      return "fresh ESM and CommonJS consumers strict-typecheck";
    });
    prove("npm.bin.smoke", () => {
      const expected = requireNpmConsumer();
      const bin = join(consumer, "node_modules", ".bin", process.platform === "win32" ? `${expected.npm.bin}.cmd` : expected.npm.bin);
      runOrThrow(runner, bin, ["--help"], consumer, env);
      return `fresh ${expected.npm.bin} executable`;
    });
    // The MCP server is the package's second bin over the kit runtime (campaign 2 PR 7); there is no ./mcp export.
    prove("npm.mcp.smoke", () => {
      const expected = requireNpmConsumer();
      const name = `${expected.npm.bin}-mcp`;
      const bin = join(consumer, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);
      runOrThrow(runner, bin, ["--help"], consumer, env);
      return `fresh ${name} executable`;
    });

    const pythonDist = join(temp, "python-dist");
    const buildPython = (): ReleaseManifest => {
      const expected = requireManifest();
      // Hatchling always adds the nearest .gitignore up to the repository root to the sdist, so a kit
      // inside a git work tree built in place ships the repository's .gitignore. The package is built
      // from a staging copy of exactly the files the sdist lists. The temp dir itself may sit inside a
      // work tree (TMPDIR under a checkout), so empty .git and .hg markers stop hatchling's search at
      // the staging folder.
      const stage = join(temp, "python-source");
      mkdirSync(stage, { recursive: true });
      writeFileSync(join(stage, ".git"), "");
      writeFileSync(join(stage, ".hg"), "");
      for (const entry of expected.python.sdistFiles) {
        const rel = entry.slice(entry.indexOf("/") + 1);
        if (rel === "PKG-INFO") continue;
        mkdirSync(dirname(join(stage, rel)), { recursive: true });
        writeFileSync(join(stage, rel), readFileSync(join(dir, rel)));
      }
      runOrThrow(runner, "python3", ["-m", "build", "--wheel", "--sdist", "--outdir", pythonDist, stage], dir, env);
      const entries = existsSync(pythonDist) ? readdirSync(pythonDist) : [];
      wheel = entries.find((entry) => entry.endsWith(".whl")) ?? "";
      sdist = entries.find((entry) => entry.endsWith(".tar.gz")) ?? "";
      if (!wheel || !sdist) throw new Error("Python build did not produce one wheel and one sdist");
      return expected;
    };
    let builtPython: ReleaseManifest | undefined;
    const requirePythonBuild = (): ReleaseManifest => {
      builtPython ??= buildPython();
      return builtPython;
    };
    const inspectPythonArchive = (kind: "wheel" | "sdist"): string[] => {
      requirePythonBuild();
      const file = join(pythonDist, kind === "wheel" ? wheel : sdist);
      const script = kind === "wheel"
        ? "import json,sys,zipfile; print(json.dumps(sorted(zipfile.ZipFile(sys.argv[1]).namelist())))"
        : "import json,sys,tarfile; print(json.dumps(sorted(tarfile.open(sys.argv[1]).getnames())))";
      const result = runOrThrow(runner, "python3", ["-c", script, file], dir, env);
      const parsed = JSON.parse(result.stdout) as unknown;
      if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) throw new Error(`${kind} listing was not a string array`);
      return parsed as string[];
    };
    prove("python.wheel.contents", () => exactContents(inspectPythonArchive("wheel"), requireManifest().python.wheelFiles, "wheel"));
    prove("python.sdist.contents", () => exactContents(inspectPythonArchive("sdist"), requireManifest().python.sdistFiles, "sdist"));

    const requirePythonInstall = (): ReleaseManifest => {
      const expected = requirePythonBuild();
      if (venv) return expected;
      venv = join(temp, "python-consumer");
      runOrThrow(runner, "python3", ["-m", "venv", venv], dir, env);
      runOrThrow(runner, pythonExecutable(venv), ["-m", "pip", "install", "--disable-pip-version-check", join(pythonDist, wheel)], dir, env);
      return expected;
    };
    prove("python.wheel.install.import", () => {
      const expected = requirePythonInstall();
      runOrThrow(runner, pythonExecutable(venv), ["-c", `import importlib; importlib.import_module(${JSON.stringify(expected.python.import)})`], dir, env);
      return `fresh wheel import ${expected.python.import}`;
    });
    prove("python.wheel.pytyped", () => {
      const expected = requirePythonInstall();
      const script = `import importlib,pathlib; m=importlib.import_module(${JSON.stringify(expected.python.import)}); p=pathlib.Path(m.__file__).parent/'py.typed'; assert p.is_file(), p`;
      runOrThrow(runner, pythonExecutable(venv), ["-c", script], dir, env);
      return "installed wheel carries py.typed";
    });
    prove("python.wheel.pyright", () => {
      const expected = requirePythonInstall();
      const result = runner(process.execPath, [resolveArtifactTool("pyright"), "--pythonpath", pythonExecutable(venv), "--verifytypes", expected.python.import, "--ignoreexternal", "--outputjson"], { cwd: dir, env: pythonToolEnv(env, venv) });
      if (result.status !== 0 && result.status !== 1) throw new Error(`Pyright exited ${result.status}`);
      const consumer = runOrThrow(runner, process.execPath, [resolveArtifactTool("pyright"), "--pythonpath", pythonExecutable(venv), "typecheck.py", "--outputjson"], join(dir, "tests"), pythonToolEnv(env, venv));
      return `${provePyright(result.stdout)} for ${expected.python.import}; ${provePyrightConsumer(consumer.stdout)}`;
    });
    const requireSdistInstall = (): ReleaseManifest => {
      const expected = requirePythonBuild();
      if (sdistVenv) return expected;
      sdistVenv = join(temp, "python-sdist-consumer");
      runOrThrow(runner, "python3", ["-m", "venv", sdistVenv], dir, env);
      runOrThrow(runner, pythonExecutable(sdistVenv), ["-m", "pip", "install", "--disable-pip-version-check", join(pythonDist, sdist)], dir, env);
      return expected;
    };
    prove("python.sdist.install.import", () => {
      const expected = requireSdistInstall();
      runOrThrow(runner, pythonExecutable(sdistVenv), ["-c", `import importlib; importlib.import_module(${JSON.stringify(expected.python.import)})`], dir, env);
      return `fresh sdist import ${expected.python.import}`;
    });
    prove("python.sdist.pytyped", () => {
      const expected = requireSdistInstall();
      const script = `import importlib,pathlib; m=importlib.import_module(${JSON.stringify(expected.python.import)}); p=pathlib.Path(m.__file__).parent/'py.typed'; assert p.is_file(), p`;
      runOrThrow(runner, pythonExecutable(sdistVenv), ["-c", script], dir, env);
      return "installed sdist carries py.typed";
    });
    prove("python.sdist.pyright", () => {
      const expected = requireSdistInstall();
      const result = runner(process.execPath, [resolveArtifactTool("pyright"), "--pythonpath", pythonExecutable(sdistVenv), "--verifytypes", expected.python.import, "--ignoreexternal", "--outputjson"], { cwd: dir, env: pythonToolEnv(env, sdistVenv) });
      if (result.status !== 0 && result.status !== 1) throw new Error(`Pyright exited ${result.status}`);
      const consumer = runOrThrow(runner, process.execPath, [resolveArtifactTool("pyright"), "--pythonpath", pythonExecutable(sdistVenv), "typecheck.py", "--outputjson"], join(dir, "tests"), pythonToolEnv(env, sdistVenv));
      return `${provePyright(result.stdout)} for sdist ${expected.python.import}; ${provePyrightConsumer(consumer.stdout)}`;
    });

    prove("quickstart.typescript", () => {
      const expected = requireNpmConsumer();
      const packageDir = join(consumer, "node_modules", ...expected.npm.name.split("/"));
      runOrThrow(runner, "node", [join(packageDir, expected.quickstarts.typescript), "--check"], consumer, env);
      return "packaged TypeScript quickstart executes";
    });
    prove("quickstart.python.sync", () => {
      const expected = requirePythonInstall();
      runOrThrow(runner, pythonExecutable(venv), [join(dir, expected.quickstarts.pythonSync), "--check"], dir, env);
      return "sync Python quickstart executes against installed wheel";
    });
    prove("quickstart.python.async", () => {
      const expected = requirePythonInstall();
      runOrThrow(runner, pythonExecutable(venv), [join(dir, expected.quickstarts.pythonAsync), "--check"], dir, env);
      return "async Python quickstart executes against installed wheel";
    });
    prove("tests.generated.typescript", () => {
      const expected = requireNpmConsumer();
      runOrThrow(runner, "node", [join(dir, expected.smokeTests.typescript)], dir, env);
      return "generated TypeScript smoke tests pass";
    });
    prove("tests.generated.python", () => {
      const expected = requirePythonInstall();
      runOrThrow(runner, pythonExecutable(venv), [join(dir, expected.smokeTests.python)], dir, env);
      return "generated Python smoke tests pass against installed wheel";
    });
    prove("release.artifacts", () => {
      if (checks.some((check) => check.status === "failed")) throw new Error("proved artifacts not materialized because an earlier check failed");
      if (!npmPack || !wheel || !sdist) throw new Error("proved package artifacts are unavailable");
      const releaseDir = options.releaseDir === false ? undefined : (options.releaseDir ?? join(dir, "release"));
      if (!releaseDir) throw new Error("proved artifact materialization is required for a passing report");
      ensureSafeDirectory(releaseDir);
      ensureSafeDirectory(releaseDir, "npm");
      ensureSafeDirectory(releaseDir, "pypi");
      const targets = {
        npmTarball: `npm/${npmPack.filename}`,
        pythonWheel: `pypi/${wheel}`,
        pythonSdist: `pypi/${sdist}`,
      };
      const copies = [
        [join(temp, "npm-pack", npmPack.filename), targets.npmTarball],
        [join(pythonDist, wheel), targets.pythonWheel],
        [join(pythonDist, sdist), targets.pythonSdist],
      ] as const;
      for (const [source, target] of copies) {
        writeImmutableGenerated(
          releaseDir,
          target,
          readRegularFile(source, `proved source ${basename(source)}`),
          `refusing to overwrite changed proved artifact ${basename(target)}`,
        );
      }
      const sha256 = Object.fromEntries(Object.values(targets).map((relative) => [
        relative,
        createHash("sha256").update(readRegularFile(join(releaseDir, relative), `proved artifact ${relative}`)).digest("hex"),
      ]));
      const sums = `${Object.entries(sha256).map(([path, hash]) => `${hash}  ${path}`).join("\n")}\n`;
      // Archive bytes stay immutable. This derived index intentionally follows
      // the current proved version so one kit directory can publish again.
      atomicWriteGenerated(releaseDir, "SHA256SUMS", sums);
      materialized = { ...targets, sha256 };
      return `materialized 3 immutable files with SHA-256 under ${basename(releaseDir)}`;
    });
  } finally {
    if (!options.keepTemp) rmSync(temp, { recursive: true, force: true });
  }

  return report();
}

export function formatArtifactProof(report: ArtifactProofReport): string {
  const lines = [
    `${report.ok ? "PASS" : "FAIL"} artifact proof ${report.package.npm} / ${report.package.pypi} ${report.package.version}`,
    ...report.checks.map((check) => `${check.status === "passed" ? "ok" : "FAILED"}  ${check.id}  ${check.evidence}`),
  ];
  return `${lines.join("\n")}\n`;
}
