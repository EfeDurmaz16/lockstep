import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { readRegularFileWithin } from "./safe-write.js";
import {
  sha256Bytes,
  sha256Canonical,
  type CorpusRegistry,
  type CorpusSpecRecord,
} from "./corpus-registry.js";

export interface CorpusLockEntry {
  id: string;
  sourceIdentity: string;
  file: string;
  bytes: number;
  rawSha256: string;
  canonicalDocumentSha256: string;
}

export interface CorpusLock {
  format: 1;
  dataset: string;
  datasetSha256: string;
  inputSetSha256: string;
  entries: CorpusLockEntry[];
}

export interface CorpusLockVerification {
  lockSha256: string;
  entries: CorpusLockEntry[];
  missing: string[];
  changed: { id: string; expected: string; actual: string }[];
}

export function corpusObjectRelativePath(entry: Pick<CorpusLockEntry, "rawSha256">): string {
  return `corpus/objects/sha256/${entry.rawSha256}`;
}

export function corpusInputRelativePath(spec: CorpusSpecRecord, entry: CorpusLockEntry): string {
  return spec.url ? corpusObjectRelativePath(entry) : spec.file;
}

export function corpusInputFilePath(registry: CorpusRegistry, spec: CorpusSpecRecord, entry: CorpusLockEntry): string {
  return resolve(registry.root, corpusInputRelativePath(spec, entry));
}

export function readCorpusInput(registry: CorpusRegistry, spec: CorpusSpecRecord, entry: CorpusLockEntry, label: string): Buffer {
  return readRegularFileWithin(registry.root, corpusInputRelativePath(spec, entry), label);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function rejectUnknown(record: Record<string, unknown>, known: readonly string[], label: string): void {
  const allowed = new Set(known);
  const unknown = Object.keys(record).find((key) => !allowed.has(key));
  if (unknown) throw new Error(`${label} has unknown field ${unknown}`);
}

function digest(value: unknown, label: string): string {
  const result = requiredString(value, label);
  if (!/^[a-f0-9]{64}$/.test(result)) throw new Error(`${label} must be a lowercase SHA-256 digest`);
  return result;
}

export function parseCorpusDocument(bytes: Uint8Array, label: string): unknown {
  let parsed: unknown;
  try {
    parsed = parseYaml(Buffer.from(bytes).toString("utf8"));
  } catch (error) {
    throw new Error(`${label} is not JSON or YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed)) throw new Error(`${label} must contain an OpenAPI object`);
  const version = parsed.openapi ?? parsed.swagger;
  if (typeof version !== "string" || !version) throw new Error(`${label} has no openapi or swagger version`);
  if (!isRecord(parsed.info)) throw new Error(`${label} has no info object`);
  return parsed;
}

export function corpusLockEntry(
  spec: CorpusSpecRecord,
  bytes: Uint8Array,
): CorpusLockEntry {
  const parsed = parseCorpusDocument(bytes, spec.id);
  return {
    id: spec.id,
    sourceIdentity: spec.sourceIdentity,
    file: spec.file,
    bytes: bytes.byteLength,
    rawSha256: sha256Bytes(bytes),
    canonicalDocumentSha256: sha256Canonical(parsed),
  };
}

function parseEntry(value: unknown, index: number): CorpusLockEntry {
  const label = `entries[${index}]`;
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  rejectUnknown(value, ["id", "sourceIdentity", "file", "bytes", "rawSha256", "canonicalDocumentSha256"], label);
  const bytes = value.bytes;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) throw new Error(`${label}.bytes must be a positive integer`);
  return {
    id: requiredString(value.id, `${label}.id`),
    sourceIdentity: requiredString(value.sourceIdentity, `${label}.sourceIdentity`),
    file: requiredString(value.file, `${label}.file`),
    bytes,
    rawSha256: digest(value.rawSha256, `${label}.rawSha256`),
    canonicalDocumentSha256: digest(value.canonicalDocumentSha256, `${label}.canonicalDocumentSha256`),
  };
}

export function parseCorpusLock(registry: CorpusRegistry, text: string): CorpusLock {
  const raw = JSON.parse(text) as unknown;
  if (!isRecord(raw) || raw.format !== 1) throw new Error("corpus lock format must be 1");
  rejectUnknown(raw, ["format", "dataset", "datasetSha256", "inputSetSha256", "entries"], "corpus lock");
  const dataset = requiredString(raw.dataset, "dataset");
  const datasetSha256 = digest(raw.datasetSha256, "datasetSha256");
  const inputSetSha256 = digest(raw.inputSetSha256, "inputSetSha256");
  if (dataset !== registry.dataset) throw new Error(`corpus lock dataset ${dataset} does not match ${registry.dataset}`);
  if (datasetSha256 !== registry.datasetSha256) throw new Error("corpus lock does not bind the current normalized dataset");
  if (!Array.isArray(raw.entries)) throw new Error("corpus lock entries must be an array");
  const entries = raw.entries.map(parseEntry);
  const byId = new Map<string, CorpusLockEntry>();
  const byRaw = new Map<string, string>();
  const byCanonical = new Map<string, string>();
  for (const entry of entries) {
    if (byId.has(entry.id)) throw new Error(`duplicate corpus lock id ${entry.id}`);
    byId.set(entry.id, entry);
    const rawOwner = byRaw.get(entry.rawSha256);
    if (rawOwner) throw new Error(`corpus lock entries ${rawOwner} and ${entry.id} have identical bytes`);
    byRaw.set(entry.rawSha256, entry.id);
    const canonicalOwner = byCanonical.get(entry.canonicalDocumentSha256);
    if (canonicalOwner) throw new Error(`corpus lock entries ${canonicalOwner} and ${entry.id} have the same canonical OpenAPI document`);
    byCanonical.set(entry.canonicalDocumentSha256, entry.id);
  }
  if (entries.length !== registry.specs.length) {
    throw new Error(`corpus lock has ${entries.length} entries, expected ${registry.specs.length}`);
  }
  for (const spec of registry.specs) {
    const entry = byId.get(spec.id);
    if (!entry) throw new Error(`corpus lock is missing ${spec.id}`);
    if (entry.sourceIdentity !== spec.sourceIdentity || entry.file !== spec.file) {
      throw new Error(`corpus lock identity mismatch for ${spec.id}`);
    }
  }
  entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const actualInputSetSha256 = sha256Canonical(entries);
  if (inputSetSha256 !== actualInputSetSha256) throw new Error("corpus lock inputSetSha256 does not match its entries");
  return { format: 1, dataset, datasetSha256, inputSetSha256, entries };
}

export function loadCorpusLock(registry: CorpusRegistry, lockPath: string): { lock: CorpusLock; text: string } {
  const text = readRegularFileWithin(registry.root, lockPath, "corpus lock").toString("utf8");
  return { lock: parseCorpusLock(registry, text), text };
}

export function verifyCorpusLock(registry: CorpusRegistry, lockPath: string): CorpusLockVerification {
  const { lock, text } = loadCorpusLock(registry, lockPath);
  const byId = new Map(lock.entries.map((entry) => [entry.id, entry]));
  const missing: string[] = [];
  const changed: CorpusLockVerification["changed"] = [];
  for (const spec of registry.specs) {
    const expected = byId.get(spec.id);
    if (!expected) continue;
    const file = corpusInputFilePath(registry, spec, expected);
    if (!existsSync(file)) {
      missing.push(spec.id);
      continue;
    }
    const actual = corpusLockEntry(spec, readCorpusInput(registry, spec, expected, `corpus input ${spec.id}`));
    if (
      actual.bytes !== expected.bytes
      || actual.rawSha256 !== expected.rawSha256
      || actual.canonicalDocumentSha256 !== expected.canonicalDocumentSha256
    ) {
      changed.push({ id: spec.id, expected: expected.rawSha256, actual: actual.rawSha256 });
    }
  }
  return { lockSha256: sha256Bytes(text), entries: lock.entries, missing, changed };
}

export function formatCorpusLock(lock: CorpusLock): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}
