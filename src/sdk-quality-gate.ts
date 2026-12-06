import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  ARTIFACT_CHECK_IDS,
  parseReleaseManifest,
  runArtifactProof,
  type ArtifactProofReport,
} from "./artifact-proof.js";
import type { GenerateResult } from "./legacy-emit/plan.js";
import { generateKit, kitFiles } from "./kit/generate.js";
import { inputsOf, projectLoadOptions, type GenerationInputs } from "./kit/inputs.js";
import { fixedGeneratorRef } from "./generator-identity.js";
import type { ApiIR } from "./ir.js";
import { lockOfText, type LockV2 } from "./lock/v2.js";
import type { LockfileV1 } from "./lock/v1-types.js";
import { GRAPH_FILE } from "./graph/serialize.js";
import { graphOfView, legacyApi } from "./graph/legacy.js";
import { loadProjectFile, type ProjectConfig } from "./project.js";
import { RUNTIME_STAMP_FILE, userOwnedOfStamp } from "./emit/vendor.js";
import { irSha256Of, parseArtifactManifest } from "./release-artifacts.js";
import { gatePublicSdkSurface } from "./sdk-quality-surface.js";
import { operationKey } from "./match/key.js";
import { parseSurfaceManifest, SURFACE_MANIFEST_V2_FILE } from "./surface/manifest.js";
import { legacyNamesOfKit } from "./legacy-emit/adapter.js";
import { writeGenerated } from "./write.js";

export const SDK_QUALITY_CHECK_IDS = [
  "input.present",
  "config.present",
  "lock.authority",
  "ir.complete",
  "generate.first",
  "generate.second",
  "tree.deterministic",
  "manifest.lock",
  "manifest.surface",
  "manifest.artifact",
  "surface.contract",
  "cold.proof",
  "golden.identity",
  "golden.files",
] as const;

export const SDK_QUALITY_CORPUS_CHECK_IDS = [
  "registry.parse",
  "registry.discovery",
  "golden.parse",
  "corpus.ids",
] as const;

/** PR55 stable IDs consumed without rebuilding its already generated tree. */
export const SDK_QUALITY_ARTIFACT_CHECK_IDS = ARTIFACT_CHECK_IDS;

export type SdkQualityCheckId = (typeof SDK_QUALITY_CHECK_IDS)[number];
export type SdkQualityCorpusCheckId = (typeof SDK_QUALITY_CORPUS_CHECK_IDS)[number];

export interface SdkQualityCheck {
  id: SdkQualityCheckId;
  status: "passed" | "failed";
  evidence: string;
}

export interface SdkQualityCorpusCheck {
  id: SdkQualityCorpusCheckId;
  status: "passed" | "failed";
  evidence: string;
}

export interface SdkQualityRegistryEntry {
  id: string;
  input: string;
  config: string | null;
  lock: string | null;
}

export interface SdkQualityRegistry {
  format: 1;
  scope: "generated-kit-entrypoints";
  kits: SdkQualityRegistryEntry[];
}

export interface SdkQualityFile {
  path: string;
  bytes: number;
  sha256: string;
}

export interface SdkQualityAuthorityHashes {
  inputSha256: string;
  configSha256: string;
  sourceLockSha256: string;
}

export interface SdkQualityManifestHashes {
  generatedLockSha256: string;
  surfaceManifestSha256: string;
  artifactManifestSha256: string;
}

export interface BoundArtifactProof {
  artifactManifestSha256: string;
  proofSha256: string;
  report: ArtifactProofReport;
}

export interface SdkQualityGoldenKit {
  id: string;
  input: string;
  config: string | null;
  lock: string | null;
  authority: SdkQualityAuthorityHashes;
  manifests: SdkQualityManifestHashes;
  operationIds: string[];
  surfaceCheckIds: string[];
  files: SdkQualityFile[];
  artifactProof: BoundArtifactProof;
}

export interface SdkQualityGolden {
  format: 1;
  kits: SdkQualityGoldenKit[];
}

export interface SdkSurfaceValidationContext {
  id: string;
  repoRoot: string;
  outputDir: string;
  api: ApiIR;
  files: Readonly<Record<string, string>>;
}

export interface SdkSurfaceValidation {
  ok: boolean;
  checkIds: readonly string[];
  evidence: string;
}

export type SdkSurfaceValidator = (context: SdkSurfaceValidationContext) => SdkSurfaceValidation;

export type SdkArtifactProofRunner = (
  outputDir: string,
  entry: Readonly<SdkQualityRegistryEntry>,
) => ArtifactProofReport;

export type SdkKitGenerator = (api: ApiIR, inputs: GenerationInputs) => GenerateResult;

/** The kit `lockstep generate` writes for these inputs, in memory: generateKit over the view the gate loaded. */
export function generateQualityKit(api: ApiIR, inputs: GenerationInputs): GenerateResult {
  const kit = generateKit(graphOfView(api), inputs, { view: api });
  return { files: kitFiles(kit), ledger: kit.ledger };
}

export interface SdkQualityGateOptions {
  registryPath?: string;
  goldenPath?: string;
  mode?: "fixture" | "promotion";
  surfaceValidator?: SdkSurfaceValidator;
  keepTemp?: boolean;
}

/** Test-only dependency surface. Reports produced through this helper have no
 * promotion authority; production entrypoints never accept a proof runner. */
export interface SdkQualityGateTestOptions extends SdkQualityGateOptions {
  generator?: SdkKitGenerator;
  artifactProofRunner: SdkArtifactProofRunner;
}

export interface SdkQualityKitResult {
  id: string;
  ok: boolean;
  checks: SdkQualityCheck[];
  fileCount: number;
  operationCount: number;
  authority?: SdkQualityAuthorityHashes;
  manifests?: SdkQualityManifestHashes;
}

export interface SdkQualityReport {
  format: 1;
  ok: boolean;
  mode: "fixture" | "promotion";
  corpus: {
    registry: number;
    golden: number;
    unchangedIds: string[];
    addedIds: string[];
    removedIds: string[];
  };
  checks: SdkQualityCorpusCheck[];
  kits: SdkQualityKitResult[];
}

interface EvaluatedKit {
  result: SdkQualityKitResult;
  snapshot?: SdkQualityGoldenKit;
}

const SHA256 = /^[a-f0-9]{64}$/;
const ID = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const ABSENT_CONFIG = "lockstep:config:absent\n";
const ABSENT_LOCK = "lockstep:source-lock:absent\n";
const DEFAULT_REGISTRY = "test/fixtures/quality/kits.json";
const DEFAULT_GOLDEN = "test/fixtures/quality/golden.json";

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(",")}}`;
}

function safeRelativePath(value: unknown, label: string): string {
  if (typeof value !== "string" || !value || value.includes("\\") || value.startsWith("/") || value.split("/").includes("..")) {
    throw new Error(`${label} must be a safe relative path`);
  }
  return value;
}

function exactKeys(record: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unexpected = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unexpected.length) throw new Error(`${label} has unknown keys: ${unexpected.join(", ")}`);
}

function objectRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function nullablePath(value: unknown, label: string): string | null {
  return value === null ? null : safeRelativePath(value, label);
}

function sortedUnique(values: readonly string[], label: string): string[] {
  if (!values.every((value) => typeof value === "string" && value.length > 0)) throw new Error(`${label} must contain non-empty strings`);
  const sorted = [...values].sort(compareText);
  if (new Set(values).size !== values.length) throw new Error(`${label} contains duplicates`);
  if (JSON.stringify(values) !== JSON.stringify(sorted)) throw new Error(`${label} must be sorted`);
  return sorted;
}

export function parseSdkQualityRegistry(raw: unknown): SdkQualityRegistry {
  const record = objectRecord(raw, "quality registry");
  exactKeys(record, ["format", "scope", "kits"], "quality registry");
  if (record.format !== 1) throw new Error("quality registry format must be 1");
  if (record.scope !== "generated-kit-entrypoints") throw new Error("quality registry scope must be generated-kit-entrypoints");
  if (!Array.isArray(record.kits)) throw new Error("quality registry kits must be an array");
  if (record.kits.length === 0) throw new Error("quality registry must contain at least one kit");
  const kits = record.kits.map((rawEntry, index): SdkQualityRegistryEntry => {
    const entry = objectRecord(rawEntry, `quality registry kit ${index}`);
    exactKeys(entry, ["id", "input", "config", "lock"], `quality registry kit ${index}`);
    if (typeof entry.id !== "string" || !ID.test(entry.id)) throw new Error(`quality registry kit ${index} has an invalid id`);
    return {
      id: entry.id,
      input: safeRelativePath(entry.input, `quality registry kit ${index}.input`),
      config: nullablePath(entry.config, `quality registry kit ${index}.config`),
      lock: nullablePath(entry.lock, `quality registry kit ${index}.lock`),
    };
  });
  const ids = kits.map((entry) => entry.id);
  const inputs = kits.map((entry) => entry.input);
  sortedUnique(ids, "quality registry ids");
  if (new Set(inputs).size !== inputs.length) throw new Error("quality registry inputs contain duplicates");
  return { format: 1, scope: "generated-kit-entrypoints", kits };
}

function parseFile(raw: unknown, label: string): SdkQualityFile {
  const record = objectRecord(raw, label);
  exactKeys(record, ["path", "bytes", "sha256"], label);
  const path = safeRelativePath(record.path, `${label}.path`);
  if (!Number.isSafeInteger(record.bytes) || (record.bytes as number) < 0) throw new Error(`${label}.bytes must be a non-negative integer`);
  if (typeof record.sha256 !== "string" || !SHA256.test(record.sha256)) throw new Error(`${label}.sha256 must be SHA-256`);
  return { path, bytes: record.bytes as number, sha256: record.sha256 };
}

function hashRecord(raw: unknown, keys: readonly string[], label: string): Record<string, string> {
  const record = objectRecord(raw, label);
  exactKeys(record, keys, label);
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== "string" || !SHA256.test(value)) throw new Error(`${label}.${key} must be SHA-256`);
    out[key] = value;
  }
  return out;
}

function parseProofReport(raw: unknown, label: string): ArtifactProofReport {
  const record = objectRecord(raw, label);
  if (record.format !== 1 || typeof record.ok !== "boolean" || !Array.isArray(record.checks)) throw new Error(`${label} is not an artifact proof report`);
  return raw as ArtifactProofReport;
}

function parseGoldenKit(raw: unknown, index: number): SdkQualityGoldenKit {
  const label = `quality golden kit ${index}`;
  const record = objectRecord(raw, label);
  exactKeys(record, ["id", "input", "config", "lock", "authority", "manifests", "operationIds", "surfaceCheckIds", "files", "artifactProof"], label);
  if (typeof record.id !== "string" || !ID.test(record.id)) throw new Error(`${label}.id is invalid`);
  const authority = hashRecord(record.authority, ["inputSha256", "configSha256", "sourceLockSha256"], `${label}.authority`) as unknown as SdkQualityAuthorityHashes;
  const manifests = hashRecord(record.manifests, ["generatedLockSha256", "surfaceManifestSha256", "artifactManifestSha256"], `${label}.manifests`) as unknown as SdkQualityManifestHashes;
  if (!Array.isArray(record.operationIds)) throw new Error(`${label}.operationIds must be an array`);
  if (!Array.isArray(record.surfaceCheckIds)) throw new Error(`${label}.surfaceCheckIds must be an array`);
  if (!Array.isArray(record.files)) throw new Error(`${label}.files must be an array`);
  const files = record.files.map((file, fileIndex) => parseFile(file, `${label}.files[${fileIndex}]`));
  sortedUnique(files.map((file) => file.path), `${label}.file paths`);
  const proofRecord = objectRecord(record.artifactProof, `${label}.artifactProof`);
  exactKeys(proofRecord, ["artifactManifestSha256", "proofSha256", "report"], `${label}.artifactProof`);
  if (typeof proofRecord.artifactManifestSha256 !== "string" || !SHA256.test(proofRecord.artifactManifestSha256)) throw new Error(`${label}.artifactProof artifact hash is invalid`);
  if (typeof proofRecord.proofSha256 !== "string" || !SHA256.test(proofRecord.proofSha256)) throw new Error(`${label}.artifactProof proof hash is invalid`);
  const report = parseProofReport(proofRecord.report, `${label}.artifactProof.report`);
  const proofPayload = { artifactManifestSha256: proofRecord.artifactManifestSha256, report };
  if (sha256(canonicalJson(proofPayload)) !== proofRecord.proofSha256) throw new Error(`${label}.artifactProof proof hash disagrees with its binding or report`);
  return {
    id: record.id,
    input: safeRelativePath(record.input, `${label}.input`),
    config: nullablePath(record.config, `${label}.config`),
    lock: nullablePath(record.lock, `${label}.lock`),
    authority,
    manifests,
    operationIds: sortedUnique(record.operationIds as string[], `${label}.operationIds`),
    surfaceCheckIds: sortedUnique(record.surfaceCheckIds as string[], `${label}.surfaceCheckIds`),
    files,
    artifactProof: {
      artifactManifestSha256: proofRecord.artifactManifestSha256,
      proofSha256: proofRecord.proofSha256,
      report,
    },
  };
}

export function parseSdkQualityGolden(raw: unknown): SdkQualityGolden {
  const record = objectRecord(raw, "quality golden");
  exactKeys(record, ["format", "kits"], "quality golden");
  if (record.format !== 1) throw new Error("quality golden format must be 1");
  if (!Array.isArray(record.kits)) throw new Error("quality golden kits must be an array");
  if (record.kits.length === 0) throw new Error("quality golden must contain at least one kit");
  const kits = record.kits.map(parseGoldenKit);
  sortedUnique(kits.map((kit) => kit.id), "quality golden ids");
  return { format: 1, kits };
}

/**
 * The corpus is intentionally the complete set of user-facing OpenAPI example
 * entrypoints plus root delivery fixtures named kit-*. GraphQL is excluded
 * because it stops before generation, and nested YAML/JSON files are refs or
 * scenario data rather than independently generated kits.
 */
export function discoverSdkQualityInputs(repoRoot: string): string[] {
  const found: string[] = [];
  const examples = join(repoRoot, "examples");
  if (existsSync(examples)) {
    for (const directory of readdirSync(examples, { withFileTypes: true })) {
      if (!directory.isDirectory()) continue;
      const root = join(examples, directory.name);
      for (const file of readdirSync(root, { withFileTypes: true })) {
        if (file.isFile() && /^openapi(?:-[a-z0-9._-]+)?\.(?:yaml|yml|json)$/i.test(file.name)) {
          found.push(`examples/${directory.name}/${file.name}`);
        }
      }
    }
  }
  const fixtures = join(repoRoot, "test", "fixtures");
  if (existsSync(fixtures)) {
    for (const file of readdirSync(fixtures, { withFileTypes: true })) {
      if (file.isFile() && /^kit-[a-z0-9._-]+\.(?:yaml|yml|json)$/i.test(file.name)) {
        found.push(`test/fixtures/${file.name}`);
      }
    }
  }
  return found.sort(compareText);
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

function repoPath(repoRoot: string, path: string): string {
  const root = resolve(repoRoot);
  const resolved = resolve(root, path);
  if (resolved !== root && !resolved.startsWith(`${root}${sep}`)) throw new Error(`path escapes repository: ${path}`);
  return resolved;
}

function fileTree(root: string): SdkQualityFile[] {
  const files: SdkQualityFile[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((left, right) => compareText(left.name, right.name))) {
      const path = join(dir, entry.name);
      const rel = relative(root, path).split(sep).join("/");
      if (entry.isSymbolicLink()) throw new Error(`generated tree contains symlink ${rel}`);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) {
        const bytes = readFileSync(path);
        files.push({ path: rel, bytes: bytes.byteLength, sha256: sha256(bytes) });
      } else throw new Error(`generated tree contains non-regular entry ${rel}`);
    }
  };
  visit(root);
  return files.sort((left, right) => compareText(left.path, right.path));
}

function treeDifference(expected: readonly SdkQualityFile[], actual: readonly SdkQualityFile[]): {
  added: string[];
  deleted: string[];
  mutated: string[];
} {
  const expectedByPath = new Map(expected.map((file) => [file.path, file]));
  const actualByPath = new Map(actual.map((file) => [file.path, file]));
  const added = [...actualByPath.keys()].filter((path) => !expectedByPath.has(path)).sort(compareText);
  const deleted = [...expectedByPath.keys()].filter((path) => !actualByPath.has(path)).sort(compareText);
  const mutated = [...expectedByPath.keys()].filter((path) => {
    const left = expectedByPath.get(path);
    const right = actualByPath.get(path);
    return Boolean(left && right && (left.bytes !== right.bytes || left.sha256 !== right.sha256));
  }).sort(compareText);
  return { added, deleted, mutated };
}

function differenceEvidence(diff: ReturnType<typeof treeDifference>): string {
  const sample = (values: string[]) => values.slice(0, 4).join(", ") || "none";
  return `added ${diff.added.length} (${sample(diff.added)}), deleted ${diff.deleted.length} (${sample(diff.deleted)}), mutated ${diff.mutated.length} (${sample(diff.mutated)})`;
}

function operationIds(api: ApiIR): string[] {
  return api.resources.flatMap((resource) => resource.operations.map((operation) => `${operation.method.toUpperCase()} ${operation.path} ${operation.id}`)).sort(compareText);
}

function validateSurfaceResult(result: SdkSurfaceValidation): SdkSurfaceValidation {
  if (!result || typeof result !== "object" || typeof result.ok !== "boolean" || typeof result.evidence !== "string" || !Array.isArray(result.checkIds)) {
    throw new Error("surface validator returned an invalid result");
  }
  const ids = sortedUnique(result.checkIds, "surface validator check IDs");
  if (!ids.length) throw new Error("surface validator returned no stable check IDs");
  if (!result.ok) throw new Error(result.evidence || "surface validator failed");
  return { ...result, checkIds: ids };
}

export const PUBLIC_SDK_SURFACE_CHECK_IDS = [
  "public-surface.capabilities",
  "public-surface.documentation",
  "public-surface.naming",
  "public-surface.python.call-signatures",
  "public-surface.python.types",
  "public-surface.sync-async-parity",
  "public-surface.typescript.call-signatures",
  "public-surface.typescript.types",
] as const;

export function publicSdkSurfaceValidation(context: SdkSurfaceValidationContext): SdkSurfaceValidation {
  const plan = legacyNamesOfKit(context.api, context.files).surface;
  // The kit's surface manifest (v2, design-pr7 5.14) must name every operation the IR-derived plan names.
  const text = context.files[SURFACE_MANIFEST_V2_FILE];
  if (!text) throw new Error(`${SURFACE_MANIFEST_V2_FILE} is missing`);
  const listed = new Set(parseSurfaceManifest(text).operations.map((row) => row.key.split("#")[0]));
  const missing = plan.operations.filter((row) => !listed.has(operationKey(row.method, row.path)));
  if (missing.length) throw new Error(`${SURFACE_MANIFEST_V2_FILE} lacks ${missing.length} operations of the IR-derived surface plan (${missing.slice(0, 3).map((row) => `${row.method.toUpperCase()} ${row.path}`).join(", ")})`);
  const result = gatePublicSdkSurface(context.api, context.files, plan);
  if (!result.ok) {
    const evidence = result.mismatches
      .map((item) => `${item.language}:${item.operationRef ?? "manifest"}:${item.code}`)
      .join(", ");
    return {
      ok: false,
      checkIds: PUBLIC_SDK_SURFACE_CHECK_IDS,
      evidence: `public SDK surface failed with ${result.mismatches.length} mismatches: ${evidence}`,
    };
  }
  return {
    ok: true,
    checkIds: PUBLIC_SDK_SURFACE_CHECK_IDS,
    evidence: `${result.manifests.length} sold SDK manifests and ${plan.operations.length} operation contracts passed`,
  };
}

function validateArtifactProof(
  proof: BoundArtifactProof,
  artifactManifestSha256: string,
  releaseText: string,
  outputDir: string,
): string {
  if (proof.artifactManifestSha256 !== artifactManifestSha256) throw new Error("artifact proof is not bound to this artifact manifest");
  if (sha256(canonicalJson({ artifactManifestSha256: proof.artifactManifestSha256, report: proof.report })) !== proof.proofSha256) {
    throw new Error("artifact proof hash disagrees with its binding or report");
  }
  const report = proof.report;
  if (report.format !== 1 || report.ok !== true) throw new Error("artifact proof report is not a passing format-1 report");
  const ids = report.checks.map((check) => check.id);
  if (new Set(ids).size !== ids.length) throw new Error("artifact proof contains duplicate check IDs");
  const missing = ARTIFACT_CHECK_IDS.filter((id) => !ids.includes(id));
  const added = ids.filter((id) => !(ARTIFACT_CHECK_IDS as readonly string[]).includes(id));
  if (missing.length || added.length || ids.length !== ARTIFACT_CHECK_IDS.length) {
    throw new Error(`artifact proof stable IDs differ: ${missing.length} removed, ${added.length} added`);
  }
  if (JSON.stringify(ids) !== JSON.stringify(ARTIFACT_CHECK_IDS)) throw new Error("artifact proof stable IDs are reordered");
  const failed = report.checks.filter((check) => check.status !== "passed");
  if (failed.length) throw new Error(`artifact proof has ${failed.length} failed checks`);
  const release = parseReleaseManifest(JSON.parse(releaseText));
  if (report.package.npm !== release.npm.name || report.package.pypi !== release.python.distribution || report.package.version !== release.version) {
    throw new Error("artifact proof package identity differs from release manifest");
  }
  const artifacts = objectRecord(report.artifacts, "artifact proof materialized artifacts");
  exactKeys(artifacts, ["npmTarball", "pythonWheel", "pythonSdist", "sha256"], "artifact proof materialized artifacts");
  const targets = {
    npmTarball: safeRelativePath(artifacts.npmTarball, "artifact proof npm tarball"),
    pythonWheel: safeRelativePath(artifacts.pythonWheel, "artifact proof Python wheel"),
    pythonSdist: safeRelativePath(artifacts.pythonSdist, "artifact proof Python sdist"),
  };
  if (!targets.npmTarball.startsWith("npm/") || !targets.npmTarball.endsWith(".tgz")) throw new Error("artifact proof npm tarball path is invalid");
  if (!targets.pythonWheel.startsWith("pypi/") || !targets.pythonWheel.endsWith(".whl")) throw new Error("artifact proof Python wheel path is invalid");
  if (!targets.pythonSdist.startsWith("pypi/") || !targets.pythonSdist.endsWith(".tar.gz")) throw new Error("artifact proof Python sdist path is invalid");
  const paths = Object.values(targets);
  if (new Set(paths).size !== paths.length) throw new Error("artifact proof materialized paths must be distinct");
  const hashes = objectRecord(artifacts.sha256, "artifact proof materialized SHA-256");
  exactKeys(hashes, paths, "artifact proof materialized SHA-256");
  const releaseDir = resolve(outputDir, "release");
  if (!existsSync(releaseDir)) throw new Error("artifact proof release directory was not materialized");
  const releaseStat = lstatSync(releaseDir);
  if (releaseStat.isSymbolicLink() || !releaseStat.isDirectory()) throw new Error("artifact proof release directory must be a real directory");
  const releaseRoot = realpathSync(releaseDir);
  for (const path of paths) {
    const expected = hashes[path];
    if (typeof expected !== "string" || !SHA256.test(expected)) throw new Error(`artifact proof SHA-256 is invalid for ${path}`);
    const target = resolve(releaseRoot, path);
    if (relative(releaseRoot, target).startsWith(`..${sep}`) || relative(releaseRoot, target) === "..") throw new Error(`artifact proof path escapes release directory: ${path}`);
    let current = releaseRoot;
    for (const segment of path.split("/")) {
      current = join(current, segment);
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error(`artifact proof path contains symlink: ${path}`);
    }
    const stat = lstatSync(target);
    if (!stat.isFile()) throw new Error(`artifact proof path is not a regular file: ${path}`);
    if (sha256(readFileSync(target)) !== expected) throw new Error(`materialized artifact SHA-256 mismatch: ${path}`);
  }
  const sumsPath = join(releaseRoot, "SHA256SUMS");
  const sumsStat = lstatSync(sumsPath);
  if (sumsStat.isSymbolicLink() || !sumsStat.isFile()) throw new Error("artifact proof SHA256SUMS must be a regular file");
  const expectedSums = `${paths.map((path) => `${String(hashes[path])}  ${path}`).join("\n")}\n`;
  if (readFileSync(sumsPath, "utf8") !== expectedSums) throw new Error("artifact proof SHA256SUMS differs from materialized artifact evidence");
  return `${ids.length} stable artifact checks and 3 materialized archive digests replayed for ${artifactManifestSha256}`;
}

function boundProof(report: ArtifactProofReport, artifactManifestSha256: string): BoundArtifactProof {
  return {
    artifactManifestSha256,
    proofSha256: sha256(canonicalJson({ artifactManifestSha256, report })),
    report,
  };
}

/**
 * The inputs `lockstep generate` resolves for a registry kit (src/kit/inputs.ts, the one options builder): its
 * project file, its spec text and its source lock. One setting differs: resources stay flat unless the project
 * or the lock says otherwise. The public-surface check (sdk-quality-surface.ts) reads flat resource coordinates
 * only. On a nested kit it counts the deprecated flat aliases as unplanned coordinates and reads a nested
 * namespace (orders.items) as a path-fragment pseudo-resource, so it cannot grade nested names yet.
 */
function generationInputs(project: ProjectConfig | undefined, input: string, specText: string, lockText: string | undefined): GenerationInputs {
  const inputs = inputsOf(lockText !== undefined ? { lock: lockText } : {}, {
    cwd: dirname(input),
    project: project ?? null,
    specOverride: input,
    specText,
    sanitizeIds: true,
    // The golden binds kit bytes, so the record names no build: golden.json moves only with the kit bytes or the contract.
    generator: fixedGeneratorRef(),
  });
  return { ...inputs, client: { defaultNesting: "flat", ...inputs.client } };
}

function failedCheck(id: SdkQualityCheckId, error: unknown): SdkQualityCheck {
  const evidence = error instanceof Error ? error.message : String(error);
  return { id, status: "failed", evidence };
}

function passedCheck(id: SdkQualityCheckId, evidence: string): SdkQualityCheck {
  return { id, status: "passed", evidence };
}

function blocked(id: SdkQualityCheckId, reason: string): SdkQualityCheck {
  return failedCheck(id, `blocked: ${reason}`);
}

function evaluateKit(
  repoRoot: string,
  entry: SdkQualityRegistryEntry,
  expected: SdkQualityGoldenKit | undefined,
  options: {
    mode: "fixture" | "promotion";
    generator: SdkKitGenerator;
    keepTemp: boolean;
    surfaceValidator?: SdkSurfaceValidator;
    artifactProofRunner: SdkArtifactProofRunner;
  },
): EvaluatedKit {
  const checks = new Map<SdkQualityCheckId, SdkQualityCheck>();
  const record = (check: SdkQualityCheck): void => { checks.set(check.id, check); };
  let specText: string | undefined;
  let project: ProjectConfig | undefined;
  let configText: string | undefined;
  let sourceLockText: string | undefined;
  let sourceLock: LockV2 | LockfileV1 | undefined;
  let api: ApiIR | undefined;
  let firstFiles: Record<string, string> | undefined;
  let secondFiles: Record<string, string> | undefined;
  let firstTree: SdkQualityFile[] | undefined;
  let secondTree: SdkQualityFile[] | undefined;
  let authority: SdkQualityAuthorityHashes | undefined;
  let manifests: SdkQualityManifestHashes | undefined;
  let surfaceCheckIds: string[] | undefined;
  let proof: BoundArtifactProof | undefined;
  const firstDir = mkdtempSync(join(tmpdir(), `lockstep-quality-${entry.id.replaceAll(".", "-")}-a-`));
  const secondDir = mkdtempSync(join(tmpdir(), `lockstep-quality-${entry.id.replaceAll(".", "-")}-b-`));

  try {
    try {
      const input = repoPath(repoRoot, entry.input);
      if (!existsSync(input) || !lstatSync(input).isFile()) throw new Error(`input missing: ${entry.input}`);
      specText = readFileSync(input, "utf8");
      record(passedCheck("input.present", `${entry.input} ${Buffer.byteLength(specText)} bytes`));
    } catch (error) {
      record(failedCheck("input.present", error));
    }

    try {
      if (entry.config === null) {
        configText = ABSENT_CONFIG;
        record(passedCheck("config.present", "registry explicitly declares no project config"));
      } else {
        const path = repoPath(repoRoot, entry.config);
        if (!existsSync(path) || !lstatSync(path).isFile()) throw new Error(`config missing: ${entry.config}`);
        configText = readFileSync(path, "utf8");
        project = loadProjectFile(path);
        record(passedCheck("config.present", `${entry.config} ${Buffer.byteLength(configText)} bytes`));
      }
    } catch (error) {
      record(failedCheck("config.present", error));
    }

    try {
      if (entry.lock === null) {
        sourceLockText = ABSENT_LOCK;
        record(passedCheck("lock.authority", "registry explicitly declares no source lock"));
      } else {
        const path = repoPath(repoRoot, entry.lock);
        if (!existsSync(path) || !lstatSync(path).isFile()) throw new Error(`source lock missing: ${entry.lock}`);
        sourceLockText = readFileSync(path, "utf8");
        const found = lockOfText(sourceLockText);
        sourceLock = found.lock ?? found.v1;
        record(passedCheck("lock.authority", `${entry.lock} format ${sourceLock.format}`));
      }
    } catch (error) {
      record(failedCheck("lock.authority", error));
    }

    if (specText !== undefined && configText !== undefined && sourceLockText !== undefined) {
      authority = {
        inputSha256: sha256(specText),
        configSha256: sha256(configText),
        sourceLockSha256: sha256(sourceLockText),
      };
    }

    if (specText === undefined) {
      record(blocked("ir.complete", "input unavailable"));
    } else {
      try {
        api = legacyApi(repoPath(repoRoot, entry.input), { text: specText, ...projectLoadOptions(project) });
        const omitted = api.omitted ?? [];
        if (omitted.length) throw new Error(`IR omitted ${omitted.length} operations`);
        if (api.source.operationCount < 1) throw new Error("IR has no generated operations");
        record(passedCheck("ir.complete", `${api.source.operationCount} operations, 0 omitted`));
      } catch (error) {
        record(failedCheck("ir.complete", error));
      }
    }

    const generateInto = (id: "generate.first" | "generate.second", outputDir: string): Record<string, string> | undefined => {
      if (specText === undefined || checks.get("ir.complete")?.status !== "passed") {
        record(blocked(id, "complete IR unavailable"));
        return undefined;
      }
      try {
        if (readdirSync(outputDir).length !== 0) throw new Error("generation directory was not empty");
        const freshApi = legacyApi(repoPath(repoRoot, entry.input), { text: specText, ...projectLoadOptions(project) });
        const files = options.generator(freshApi, generationInputs(project, repoPath(repoRoot, entry.input), specText, entry.lock === null ? undefined : sourceLockText)).files;
        writeGenerated(outputDir, files);
        if (!(GRAPH_FILE in files)) throw new Error(`generated IR was skipped or omitted (no ${GRAPH_FILE})`);
        record(passedCheck(id, `${Object.keys(files).length} files written to a distinct empty directory`));
        return files;
      } catch (error) {
        record(failedCheck(id, error));
        return undefined;
      }
    };

    firstFiles = generateInto("generate.first", firstDir);
    secondFiles = generateInto("generate.second", secondDir);

    try {
      if (!firstFiles || !secondFiles) throw new Error("both generated trees are required");
      firstTree = fileTree(firstDir);
      secondTree = fileTree(secondDir);
      const diff = treeDifference(firstTree, secondTree);
      if (diff.added.length || diff.deleted.length || diff.mutated.length) throw new Error(`nondeterministic output: ${differenceEvidence(diff)}`);
      record(passedCheck("tree.deterministic", `${firstTree.length} full path/byte/SHA-256 rows agree`));
    } catch (error) {
      record(failedCheck("tree.deterministic", error));
    }

    try {
      if (!firstFiles) throw new Error("first generated tree unavailable");
      const text = firstFiles["lockstep.lock"];
      if (text === undefined) throw new Error("generated lockstep.lock is missing");
      const parsedLock = lockOfText(text);
      const lock = parsedLock.lock ?? parsedLock.v1;
      manifests = {
        generatedLockSha256: sha256(text),
        surfaceManifestSha256: "",
        artifactManifestSha256: "",
      };
      record(passedCheck("manifest.lock", `${Object.keys(lock.units).length} lock units hashed`));
    } catch (error) {
      record(failedCheck("manifest.lock", error));
    }

    try {
      if (!firstFiles || !api) throw new Error("generated files and IR are required");
      const text = firstFiles[SURFACE_MANIFEST_V2_FILE];
      if (text === undefined) throw new Error(`${SURFACE_MANIFEST_V2_FILE} is missing`);
      const parsed = parseSurfaceManifest(text);
      manifests ??= { generatedLockSha256: "", surfaceManifestSha256: "", artifactManifestSha256: "" };
      manifests.surfaceManifestSha256 = sha256(text);
      record(passedCheck("manifest.surface", `${parsed.operations.length} surface operations hashed`));
    } catch (error) {
      record(failedCheck("manifest.surface", error));
    }

    try {
      if (!firstFiles || !firstTree || !api) throw new Error("generated tree and IR are required");
      const text = firstFiles["artifact-manifest.json"];
      if (text === undefined) throw new Error("artifact-manifest.json is missing");
      const artifact = parseArtifactManifest(JSON.parse(text));
      if (artifact.irSha256 !== irSha256Of(api)) throw new Error("artifact manifest IR hash differs from parsed IR");
      const owned = userOwnedOfStamp(firstFiles[RUNTIME_STAMP_FILE], artifact.files.find((row) => row.path === RUNTIME_STAMP_FILE)?.sha256);
      const expectedTree = firstTree.filter((file) => file.path !== "artifact-manifest.json" && !owned.has(file.path));
      const diff = treeDifference(artifact.files, expectedTree);
      if (diff.added.length || diff.deleted.length || diff.mutated.length) throw new Error(`artifact manifest differs from tree: ${differenceEvidence(diff)}`);
      manifests ??= { generatedLockSha256: "", surfaceManifestSha256: "", artifactManifestSha256: "" };
      manifests.artifactManifestSha256 = sha256(text);
      record(passedCheck("manifest.artifact", `${artifact.files.length} artifact rows bind the full generated tree`));
    } catch (error) {
      record(failedCheck("manifest.artifact", error));
    }

    try {
      if (!firstFiles || !api) throw new Error("generated files and IR are required");
      if (options.mode === "promotion" && !options.surfaceValidator) throw new Error("promotion mode requires an external surface validator");
      const validator = options.surfaceValidator ?? publicSdkSurfaceValidation;
      const validation = validateSurfaceResult(validator({ id: entry.id, repoRoot, outputDir: firstDir, api, files: firstFiles }));
      surfaceCheckIds = [...validation.checkIds];
      record(passedCheck("surface.contract", validation.evidence));
    } catch (error) {
      record(failedCheck("surface.contract", error));
    }

    try {
      if (!firstFiles || !manifests?.artifactManifestSha256) throw new Error("artifact manifest unavailable");
      proof = boundProof(options.artifactProofRunner(firstDir, entry), manifests.artifactManifestSha256);
      const evidence = validateArtifactProof(proof, manifests.artifactManifestSha256, firstFiles["release-manifest.json"] ?? "", firstDir);
      if (options.mode === "fixture") {
        if (!expected?.artifactProof) throw new Error("fixture mode requires a promotion artifact proof expectation");
        if (proof.proofSha256 !== expected.artifactProof.proofSha256) {
          const expectedHashes = expected.artifactProof.report.artifacts?.sha256 ?? {};
          const actualHashes = proof.report.artifacts?.sha256 ?? {};
          const paths = [...new Set([...Object.keys(expectedHashes), ...Object.keys(actualHashes)])].sort(compareText);
          const archiveDiff = paths
            .filter((path) => expectedHashes[path] !== actualHashes[path])
            .map((path) => `${path} expected ${expectedHashes[path] ?? "missing"} actual ${actualHashes[path] ?? "missing"}`);
          const detail = archiveDiff.length
            ? archiveDiff.join("; ")
            : `proof expected ${expected.artifactProof.proofSha256} actual ${proof.proofSha256}`;
          throw new Error(`executed artifact proof differs from the reviewed promotion proof: ${detail}`);
        }
      }
      record(passedCheck("cold.proof", evidence));
    } catch (error) {
      record(failedCheck("cold.proof", error));
    }

    const actualOperationIds = api ? operationIds(api) : [];
    const canSnapshot = Boolean(
      authority
      && manifests
      && Object.values(manifests).every((hash) => SHA256.test(hash))
      && firstTree
      && surfaceCheckIds
      && proof,
    );
    const snapshot: SdkQualityGoldenKit | undefined = canSnapshot ? {
      id: entry.id,
      input: entry.input,
      config: entry.config,
      lock: entry.lock,
      authority: authority!,
      manifests: manifests!,
      operationIds: actualOperationIds,
      surfaceCheckIds: surfaceCheckIds!,
      files: firstTree!,
      artifactProof: proof!,
    } : undefined;

    try {
      if (!expected) throw new Error(`golden entry missing for ${entry.id}`);
      if (!snapshot) throw new Error("complete generated identity unavailable");
      const expectedIdentity = {
        id: expected.id,
        input: expected.input,
        config: expected.config,
        lock: expected.lock,
        authority: expected.authority,
        manifests: expected.manifests,
        operationIds: expected.operationIds,
        surfaceCheckIds: expected.surfaceCheckIds,
      };
      const actualIdentity = {
        id: snapshot.id,
        input: snapshot.input,
        config: snapshot.config,
        lock: snapshot.lock,
        authority: snapshot.authority,
        manifests: snapshot.manifests,
        operationIds: snapshot.operationIds,
        surfaceCheckIds: snapshot.surfaceCheckIds,
      };
      if (canonicalJson(actualIdentity) !== canonicalJson(expectedIdentity)) {
        const removedOperations = expected.operationIds.filter((id) => !snapshot.operationIds.includes(id));
        const addedOperations = snapshot.operationIds.filter((id) => !expected.operationIds.includes(id));
        const removedSurfaceIds = expected.surfaceCheckIds.filter((id) => !snapshot.surfaceCheckIds.includes(id));
        throw new Error(`golden identity changed: ${removedOperations.length} operation IDs removed, ${addedOperations.length} added, ${removedSurfaceIds.length} surface check IDs removed`);
      }
      record(passedCheck("golden.identity", `${snapshot.operationIds.length} operation IDs and ${snapshot.surfaceCheckIds.length} surface check IDs unchanged`));
    } catch (error) {
      record(failedCheck("golden.identity", error));
    }

    try {
      if (!expected || !firstTree) throw new Error("golden and generated trees are required");
      const diff = treeDifference(expected.files, firstTree);
      if (diff.added.length || diff.deleted.length || diff.mutated.length) throw new Error(`golden tree changed: ${differenceEvidence(diff)}`);
      record(passedCheck("golden.files", `${firstTree.length} path/byte/SHA-256 rows unchanged`));
    } catch (error) {
      record(failedCheck("golden.files", error));
    }

    for (const id of SDK_QUALITY_CHECK_IDS) {
      if (!checks.has(id)) record(blocked(id, "gate did not record the required stable row"));
    }
    const rows = SDK_QUALITY_CHECK_IDS.map((id) => checks.get(id)!);
    return {
      result: {
        id: entry.id,
        ok: rows.every((row) => row.status === "passed"),
        checks: rows,
        fileCount: firstTree?.length ?? 0,
        operationCount: actualOperationIds.length,
        ...(authority ? { authority } : {}),
        ...(manifests && Object.values(manifests).every((hash) => SHA256.test(hash)) ? { manifests } : {}),
      },
      snapshot,
    };
  } finally {
    if (!options.keepTemp) {
      rmSync(firstDir, { recursive: true, force: true });
      rmSync(secondDir, { recursive: true, force: true });
    }
  }
}

function corpusCheck(id: SdkQualityCorpusCheckId, status: "passed" | "failed", evidence: string): SdkQualityCorpusCheck {
  return { id, status, evidence };
}

function parseFileOrError<T>(path: string, parse: (raw: unknown) => T): { value?: T; error?: string } {
  try {
    return { value: parse(readJson(path)) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function runSdkQualityGateInternal(repoRoot: string, options: SdkQualityGateTestOptions): SdkQualityReport {
  const root = resolve(repoRoot);
  const mode = options.mode ?? "fixture";
  const registryResult = parseFileOrError(repoPath(root, options.registryPath ?? DEFAULT_REGISTRY), parseSdkQualityRegistry);
  const goldenResult = parseFileOrError(repoPath(root, options.goldenPath ?? DEFAULT_GOLDEN), parseSdkQualityGolden);
  const registry = registryResult.value;
  const golden = goldenResult.value;
  const checks: SdkQualityCorpusCheck[] = [];
  checks.push(corpusCheck("registry.parse", registry ? "passed" : "failed", registry ? `${registry.kits.length} registry kits` : (registryResult.error ?? "registry unavailable")));

  const discovered = discoverSdkQualityInputs(root);
  const registered = registry?.kits.map((entry) => entry.input).sort(compareText) ?? [];
  const discoveryAdded = discovered.filter((path) => !registered.includes(path));
  const discoveryMissing = registered.filter((path) => !discovered.includes(path));
  checks.push(corpusCheck(
    "registry.discovery",
    registry && !discoveryAdded.length && !discoveryMissing.length ? "passed" : "failed",
    registry
      ? `${discovered.length} discovered, ${discoveryAdded.length} unregistered, ${discoveryMissing.length} missing`
      : "registry unavailable",
  ));
  checks.push(corpusCheck("golden.parse", golden ? "passed" : "failed", golden ? `${golden.kits.length} golden kits` : (goldenResult.error ?? "golden unavailable")));

  const registryIds = registry?.kits.map((entry) => entry.id) ?? [];
  const goldenIds = golden?.kits.map((entry) => entry.id) ?? [];
  const unchangedIds = registryIds.filter((id) => goldenIds.includes(id));
  const addedIds = registryIds.filter((id) => !goldenIds.includes(id));
  const removedIds = goldenIds.filter((id) => !registryIds.includes(id));
  checks.push(corpusCheck(
    "corpus.ids",
    registry && golden && !addedIds.length && !removedIds.length ? "passed" : "failed",
    `${unchangedIds.length} unchanged, ${addedIds.length} added, ${removedIds.length} removed`,
  ));

  const goldenById = new Map(golden?.kits.map((kit) => [kit.id, kit]) ?? []);
  const kits = (registry?.kits ?? []).map((entry) => evaluateKit(root, entry, goldenById.get(entry.id), {
    mode,
    generator: options.generator ?? generateQualityKit,
    keepTemp: options.keepTemp ?? false,
    surfaceValidator: options.surfaceValidator,
    artifactProofRunner: options.artifactProofRunner,
  }).result);
  return {
    format: 1,
    ok: checks.every((check) => check.status === "passed") && kits.every((kit) => kit.ok),
    mode,
    corpus: {
      registry: registryIds.length,
      golden: goldenIds.length,
      unchangedIds,
      addedIds,
      removedIds,
    },
    checks,
    kits,
  };
}

export function runSdkQualityGate(repoRoot: string, options: SdkQualityGateOptions = {}): SdkQualityReport {
  return runSdkQualityGateInternal(repoRoot, {
    ...options,
    generator: generateQualityKit,
    artifactProofRunner: (outputDir) => runArtifactProof(outputDir, { initialRelease: true }),
  });
}

/** Unit-test seam for corrupt-runner and corrupt-generator adversarial cases.
 * Never use this report as promotion evidence. */
export function runSdkQualityGateForTesting(repoRoot: string, options: SdkQualityGateTestOptions): SdkQualityReport {
  return runSdkQualityGateInternal(repoRoot, options);
}

function captureSdkQualityGoldenInternal(
  repoRoot: string,
  registryPath: string,
  surfaceValidator: SdkSurfaceValidator,
  artifactProofRunner: SdkArtifactProofRunner,
): SdkQualityGolden {
  const root = resolve(repoRoot);
  const registry = parseSdkQualityRegistry(readJson(repoPath(root, registryPath)));
  const kits = registry.kits.map((entry) => {
    const evaluated = evaluateKit(root, entry, undefined, {
      mode: "promotion",
      generator: generateQualityKit,
      keepTemp: false,
      surfaceValidator,
      artifactProofRunner,
    });
    const required = evaluated.result.checks.filter((check) => check.id !== "golden.identity" && check.id !== "golden.files");
    if (required.some((check) => check.status === "failed")) {
      throw new Error(`${entry.id} failed capture: ${required.filter((check) => check.status === "failed").map((check) => check.evidence).join("; ")}`);
    }
    if (!evaluated.snapshot) throw new Error(`${entry.id} could not produce a complete golden snapshot`);
    return evaluated.snapshot;
  });
  return { format: 1, kits };
}

/** Unit-test seam only. Production capture always invokes the real proof engine
 * with its real command runner and a materialized release directory. */
export function captureSdkQualityGoldenForTesting(
  repoRoot: string,
  registryPath: string,
  surfaceValidator: SdkSurfaceValidator,
  artifactProofRunner: SdkArtifactProofRunner,
): SdkQualityGolden {
  return captureSdkQualityGoldenInternal(repoRoot, registryPath, surfaceValidator, artifactProofRunner);
}

export function formatSdkQualityReport(report: SdkQualityReport): string {
  const lines = [
    `${report.ok ? "PASS" : "FAIL"} SDK quality gate ${report.mode}: ${report.corpus.unchangedIds.length} unchanged, ${report.corpus.addedIds.length} added, ${report.corpus.removedIds.length} removed`,
    ...report.checks.map((check) => `${check.status === "passed" ? "ok" : "FAILED"}  ${check.id}  ${check.evidence}`),
    ...report.kits.flatMap((kit) => [
      `${kit.ok ? "ok" : "FAILED"}  kit ${kit.id}  ${kit.operationCount} operations, ${kit.fileCount} files`,
      ...kit.checks.map((check) => `  ${check.status === "passed" ? "ok" : "FAILED"}  ${check.id}  ${check.evidence}`),
    ]),
  ];
  return `${lines.join("\n")}\n`;
}
