/**
 * The kit record (design-pr8 2.8): artifact-manifest.json, format 2. It says which generator wrote the
 * kit, from which inputs (as digests), and the pristine bytes of every file generateKit wrote. verify
 * (kit/verify.ts) reads it to tell a person's edit from an input change from another generator; publish
 * and the artifact proof read its file rows (through src/release-artifacts.ts).
 *
 * A format 1 record (written before contract 1) is read into the same shape, with the input digests
 * left empty and `from: 1`, so an old kit is still verified file by file and told how to upgrade.
 */
import { createHash } from "node:crypto";
import { packageTreeDigest, parseGeneratorRef, type GeneratorRef } from "../generator-identity.js";
import type { Digest } from "../source/document.js";
import { inputDigests, inputsFingerprint, type GenerationInputs, type InputDigests } from "./inputs.js";
import type { KitTree } from "./tree.js";

export const ARTIFACT_MANIFEST_FILE = "artifact-manifest.json";
export const RELEASE_MANIFEST_FILE = "release-manifest.json";

export interface ManifestFile {
  path: string;
  bytes: number;
  sha256: string;
  /** git blob sha1, so a tree listing can be compared without reading blobs. "" in a row that carries none (format 1). */
  gitBlob: string;
}

export interface ArtifactManifestV2 {
  format: 2;
  generator: GeneratorRef;
  graph: Digest;
  inputs: {
    /** inputsFingerprint over the five digests below. */
    fingerprint: Digest;
    spec: Digest;
    project: Digest | null;
    lock: Digest | null;
    release: Digest;
    pins: Digest;
  };
  /**
   * Pristine bytes: what generateKit wrote, sorted by path. The manifest does not list itself. Unlike the
   * design's first text it does list release-manifest.json: the artifact proof and the quality gate bind
   * that file's bytes through this list.
   */
  files: ManifestFile[];
}

export type ManifestRead =
  | { ok: true; manifest: ArtifactManifestV2; from: 2 | 1 }
  | { ok: false; problem: "missing" | "invalid"; detail: string };

/** Hash formats a format 1 record could carry in irSha256 (src/release-artifacts.ts IR_FORMAT). */
export interface LegacyRecordFacts {
  /** 2: irSha256 is the graph digest; absent: the legacy IR's canonical JSON. */
  irFormat?: 2;
}

const SHA256 = /^[a-f0-9]{64}$/;
const SHA1 = /^[a-f0-9]{40}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
/** The format 1 reading of an input digest nobody recorded. */
const UNRECORDED: Digest = "sha256:";

/** sha256 hex of a file's bytes; a string is read as UTF-8. The one hash the record, the seal and verify use. */
export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The id git gives these bytes as a blob; a string is read as UTF-8. */
export function gitBlobId(bytes: Buffer | string): string {
  const raw = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes;
  return createHash("sha1").update(`blob ${raw.byteLength}\0`).update(raw).digest("hex");
}

function byPath(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** One file row of the record. */
export function manifestFile(path: string, text: string): ManifestFile {
  const bytes = Buffer.from(text, "utf8");
  return { path, bytes: bytes.byteLength, sha256: sha256Hex(bytes), gitBlob: gitBlobId(bytes) };
}

/** The record of a generated kit. Pure: everything it states comes from the kit's files and the inputs. */
export function renderArtifactManifest(kit: { files: Iterable<{ path: string; text: string }>; graph: Digest }, inputs: GenerationInputs): string {
  const texts = new Map<string, string>();
  for (const file of kit.files) if (file.path !== ARTIFACT_MANIFEST_FILE) texts.set(file.path, file.text);
  const digests = inputDigests(inputs, (path) => texts.get(path));
  const generator = inputs.generator;
  const manifest: ArtifactManifestV2 = {
    format: 2,
    generator: {
      name: "lockstep",
      version: generator.version,
      contract: generator.contract,
      ...(generator.commit ? { commit: generator.commit } : {}),
      ...(generator.tree ? { tree: generator.tree } : {}),
    },
    graph: kit.graph,
    inputs: { fingerprint: inputsFingerprint(digests), ...digests },
    files: [...texts.keys()].sort(byPath).map((path) => manifestFile(path, texts.get(path)!)),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function object(raw: unknown, what: string): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${what} must be an object`);
  return raw as Record<string, unknown>;
}

function safePath(value: unknown, index: number): string {
  if (typeof value !== "string" || !value || value === ARTIFACT_MANIFEST_FILE || value.includes("\\") || value.startsWith("/") || value.split("/").includes("..")) {
    throw new Error(`artifact manifest file ${index} has an unsafe path`);
  }
  return value;
}

function sortedUnique(paths: string[]): void {
  if (new Set(paths).size !== paths.length) throw new Error("artifact manifest contains duplicate paths");
  if (paths.some((path, index) => index > 0 && byPath(paths[index - 1]!, path) >= 0)) throw new Error("artifact manifest paths must be sorted");
}

function digestOrNull(value: unknown, what: string): Digest | null {
  if (value === null) return null;
  if (typeof value !== "string" || !DIGEST.test(value)) throw new Error(`artifact manifest inputs.${what} must be a sha256 digest or null`);
  return value as Digest;
}

function digestOf(value: unknown, what: string): Digest {
  const digest = digestOrNull(value, what);
  if (digest === null) throw new Error(`artifact manifest inputs.${what} must be a sha256 digest`);
  return digest;
}

function parseV2(record: Record<string, unknown>): ArtifactManifestV2 {
  const generator = parseGeneratorRef(record.generator);
  if (!generator || !generator.tree) throw new Error("artifact manifest format 2 needs a generator with a contract and a tree");
  if (typeof record.graph !== "string" || !DIGEST.test(record.graph)) throw new Error("artifact manifest graph must be a sha256 digest");
  const inputs = object(record.inputs, "artifact manifest inputs");
  if (!Array.isArray(record.files)) throw new Error("artifact manifest files must be an array");
  const files = record.files.map((entry, index): ManifestFile => {
    const item = object(entry, `artifact manifest file ${index}`);
    const path = safePath(item.path, index);
    if (!Number.isSafeInteger(item.bytes) || (item.bytes as number) < 0 || typeof item.sha256 !== "string" || !SHA256.test(item.sha256)) {
      throw new Error(`artifact manifest file ${index} has invalid byte or hash evidence`);
    }
    // The blob id only spares a reader the bytes; a row without one (written by hand) reads as "".
    if (item.gitBlob !== undefined && (typeof item.gitBlob !== "string" || !SHA1.test(item.gitBlob))) throw new Error(`artifact manifest file ${index} has an invalid git blob id`);
    return { path, bytes: item.bytes as number, sha256: item.sha256, gitBlob: typeof item.gitBlob === "string" ? item.gitBlob : "" };
  });
  sortedUnique(files.map((file) => file.path));
  const digests: InputDigests = {
    spec: digestOf(inputs.spec, "spec"),
    project: digestOrNull(inputs.project, "project"),
    lock: digestOrNull(inputs.lock, "lock"),
    release: digestOf(inputs.release, "release"),
    pins: digestOf(inputs.pins, "pins"),
  };
  const fingerprint = digestOf(inputs.fingerprint, "fingerprint");
  if (fingerprint !== inputsFingerprint(digests)) throw new Error("artifact manifest inputs.fingerprint does not match its digests");
  return { format: 2, generator, graph: record.graph as Digest, inputs: { fingerprint, ...digests }, files };
}

/** A format 1 record (generate before contract 1) in the format 2 shape: no input digests, no git blob ids. */
function parseV1(record: Record<string, unknown>): { manifest: ArtifactManifestV2; legacy: LegacyRecordFacts } {
  if (record.self !== "excluded" || typeof record.irSha256 !== "string" || !SHA256.test(record.irSha256)) throw new Error("artifact manifest authority fields are invalid");
  if (record.irFormat !== undefined && record.irFormat !== 2) throw new Error("artifact manifest irFormat must be 2 or absent");
  if (!Array.isArray(record.files)) throw new Error("artifact manifest files must be an array");
  const files = record.files.map((entry, index): ManifestFile => {
    const item = object(entry, `artifact manifest file ${index}`);
    const path = safePath(item.path, index);
    if (!Number.isSafeInteger(item.bytes) || (item.bytes as number) < 0 || typeof item.sha256 !== "string" || !SHA256.test(item.sha256)) {
      throw new Error(`artifact manifest file ${index} has invalid byte or hash evidence`);
    }
    return { path, bytes: item.bytes as number, sha256: item.sha256, gitBlob: "" };
  });
  sortedUnique(files.map((file) => file.path));
  const generator = parseGeneratorRef(record.generator) ?? { name: "lockstep", version: "unknown", contract: 0 };
  const empty = { spec: UNRECORDED, project: null, lock: null, release: UNRECORDED, pins: UNRECORDED };
  return {
    manifest: { format: 2, generator, graph: `sha256:${record.irSha256}`, inputs: { fingerprint: UNRECORDED, ...empty }, files },
    legacy: record.irFormat === 2 ? { irFormat: 2 } : {},
  };
}

/**
 * Parse a record's JSON, either format. `legacy` carries what only a format 1 record states (the hash format
 * of irSha256), for src/release-artifacts.ts. Throws on anything else.
 */
export function parseArtifactManifestJson(raw: unknown): { manifest: ArtifactManifestV2; from: 2 | 1; legacy?: LegacyRecordFacts } {
  const record = object(raw, "artifact manifest");
  if (record.format === 2) return { manifest: parseV2(record), from: 2 };
  if (record.format === 1) {
    const { manifest, legacy } = parseV1(record);
    return { manifest, from: 1, legacy };
  }
  throw new Error(`artifact manifest format must be 1 or 2, got ${JSON.stringify(record.format)}`);
}

/** A v1 manifest is read into the v2 shape with inputs digests left empty and from: 1. */
export function readArtifactManifest(tree: KitTree): ManifestRead {
  const text = tree.read(ARTIFACT_MANIFEST_FILE);
  if (text === undefined) return { ok: false, problem: "missing", detail: `${ARTIFACT_MANIFEST_FILE} is not in the kit` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, problem: "invalid", detail: `${ARTIFACT_MANIFEST_FILE} is not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  try {
    const { manifest, from } = parseArtifactManifestJson(raw);
    return { ok: true, manifest, from };
  } catch (error) {
    return { ok: false, problem: "invalid", detail: error instanceof Error ? error.message : String(error) };
  }
}

/** The digest of a Lockstep package tree (package.json and dist/src): what GeneratorRef.tree holds. */
export function treeDigest(packageRoot: string): Digest {
  return packageTreeDigest(packageRoot);
}
