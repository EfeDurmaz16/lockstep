import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { readRegularFileWithin } from "./safe-write.js";

export type CorpusSourceKind = "fixture" | "apis-guru" | "github-raw" | "remote";
export type CorpusGate = "required" | "quarantine";
export type CorpusStage = "compile" | "localConformance";

export interface CorpusQuarantine {
  reason: string;
  evidence?: string;
}

interface RawCorpusSpec {
  id?: unknown;
  name?: unknown;
  file?: unknown;
  url?: unknown;
  kind?: unknown;
  why?: unknown;
  quarantine?: unknown;
}

interface RawCorpusManifest {
  format?: unknown;
  dataset?: unknown;
  updated?: unknown;
  specs?: unknown;
}

export interface CorpusAlias {
  id: string;
  name: string;
  file: string;
  category: string;
}

export interface CorpusSpecRecord {
  id: string;
  name: string;
  file: string;
  url?: string;
  category: string;
  why?: string;
  sourceKind: CorpusSourceKind;
  sourceIdentity: string;
  aliases: CorpusAlias[];
  gates: Record<CorpusStage, CorpusGate>;
  quarantine: Partial<Record<CorpusStage, CorpusQuarantine>>;
}

export interface CorpusRegistry {
  format: 1;
  dataset: string;
  updated: string;
  root: string;
  manifestPath: string;
  manifestSha256: string;
  datasetSha256: string;
  declared: number;
  unique: number;
  aliasCount: number;
  specs: CorpusSpecRecord[];
}

export interface CorpusDatasetEvidence {
  format: 1;
  dataset: string;
  manifestSha256: string;
  datasetSha256: string;
  declared: number;
  unique: number;
  aliasCount: number;
  quarantined: { id: string; stage: CorpusStage; reason: string; evidence?: string }[];
}

export interface LoadCorpusRegistryOptions {
  /** Repository root. Manifest file entries are always relative to this root. */
  root?: string;
}

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function rejectUnknown(record: Record<string, unknown>, known: readonly string[], label: string): void {
  const allowed = new Set(known);
  const unknown = Object.keys(record).find((key) => !allowed.has(key));
  if (unknown) throw new Error(`${label} has unknown field ${unknown}`);
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, label);
}

function stableCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function slug(value: string): string {
  const result = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!result) throw new Error(`cannot derive corpus id from ${JSON.stringify(value)}`);
  return result;
}

function idFromFile(file: string): string {
  const withoutKnownPrefix = file.replace(/^(?:corpus\/raw\/|experiments\/generation\/fixtures\/)/, "");
  const withoutExtension = withoutKnownPrefix.replace(/\.(?:json|ya?ml)$/i, "");
  return slug(withoutExtension);
}

function safeRelativeFile(value: unknown, root: string, label: string): string {
  const file = requiredString(value, label);
  if (isAbsolute(file) || file.includes("\\")) throw new Error(`${label} must be a repository-relative POSIX path`);
  const absolute = resolve(root, file);
  const fromRoot = relative(root, absolute);
  if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error(`${label} escapes the corpus root`);
  }
  return file;
}

function sourceOf(value: unknown, file: string, label: string): {
  url?: string;
  sourceKind: CorpusSourceKind;
  sourceIdentity: string;
} {
  if (value === undefined) return { sourceKind: "fixture", sourceIdentity: `file:${file}` };
  const raw = requiredString(value, `${label}.url`);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label}.url must be an absolute HTTPS URL`);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash || parsed.search) {
    throw new Error(`${label}.url must be a credential-free HTTPS URL without a query or fragment`);
  }
  const url = parsed.toString();
  const sourceKind: CorpusSourceKind = parsed.hostname === "api.apis.guru"
    ? "apis-guru"
    : parsed.hostname === "raw.githubusercontent.com"
      ? "github-raw"
      : "remote";
  return { url, sourceKind, sourceIdentity: `url:${url}` };
}

function parseQuarantine(value: unknown, label: string): Partial<Record<CorpusStage, CorpusQuarantine>> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const raw = value as Record<string, unknown>;
  const known = new Set<CorpusStage>(["localConformance"]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key as CorpusStage)) throw new Error(`${label}.${key} is not a known corpus stage`);
  }
  const out: Partial<Record<CorpusStage, CorpusQuarantine>> = {};
  for (const stage of known) {
    const item = raw[stage];
    if (item === undefined) continue;
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`${label}.${stage} must be an object`);
    const record = item as Record<string, unknown>;
    const extra = Object.keys(record).filter((key) => key !== "reason" && key !== "evidence");
    if (extra.length) throw new Error(`${label}.${stage} has unknown field ${extra[0]}`);
    out[stage] = {
      reason: requiredString(record.reason, `${label}.${stage}.reason`),
      evidence: optionalString(record.evidence, `${label}.${stage}.evidence`),
    };
  }
  return out;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => item === undefined ? "null" : canonicalJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort(stableCompare)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("canonical JSON cannot encode this value");
  return encoded;
}

function parseSpec(raw: RawCorpusSpec, index: number, root: string): CorpusSpecRecord {
  const label = `specs[${index}]`;
  const name = requiredString(raw.name, `${label}.name`);
  const file = safeRelativeFile(raw.file, root, `${label}.file`);
  const id = raw.id === undefined ? idFromFile(file) : requiredString(raw.id, `${label}.id`);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) throw new Error(`${label}.id must match [a-z0-9][a-z0-9._-]*`);
  const category = requiredString(raw.kind, `${label}.kind`);
  const why = optionalString(raw.why, `${label}.why`);
  const source = sourceOf(raw.url, file, label);
  const quarantine = parseQuarantine(raw.quarantine, `${label}.quarantine`);
  return {
    id,
    name,
    file,
    category,
    why,
    ...source,
    aliases: [],
    gates: {
      compile: "required",
      localConformance: quarantine.localConformance ? "quarantine" : "required",
    },
    quarantine,
  };
}

function quarantineKey(value: CorpusSpecRecord): string {
  return canonicalJson(value.quarantine);
}

/** Load and normalize a corpus manifest. Duplicate source URLs are preserved as aliases,
 * never as additional denominator rows. Conflicting identities fail closed. */
export function loadCorpusRegistry(manifestPath: string, options: LoadCorpusRegistryOptions = {}): CorpusRegistry {
  const root = resolve(options.root ?? process.cwd());
  const absoluteManifest = resolve(root, manifestPath);
  const relativeManifest = relative(root, absoluteManifest);
  const text = readRegularFileWithin(root, relativeManifest, "corpus manifest").toString("utf8");
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("corpus manifest must be an object");
  rejectUnknown(parsed as Record<string, unknown>, ["format", "dataset", "updated", "specs"], "corpus manifest");
  const raw = parsed as RawCorpusManifest;
  if (raw.format !== 1) throw new Error("corpus manifest format must be 1");
  const dataset = requiredString(raw.dataset, "dataset");
  const updated = requiredString(raw.updated, "updated");
  if (!Array.isArray(raw.specs) || !raw.specs.length) throw new Error("specs must be a non-empty array");
  const declared = raw.specs.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error(`specs[${index}] must be an object`);
    const record = item as Record<string, unknown>;
    rejectUnknown(record, ["id", "name", "file", "url", "kind", "why", "quarantine"], `specs[${index}]`);
    return parseSpec(record as RawCorpusSpec, index, root);
  });

  const names = new Map<string, string>();
  const ids = new Map<string, string>();
  const files = new Map<string, string>();
  for (const spec of declared) {
    const priorName = names.get(spec.name);
    if (priorName) throw new Error(`duplicate corpus name ${spec.name}`);
    names.set(spec.name, spec.sourceIdentity);
    const priorId = ids.get(spec.id);
    if (priorId) throw new Error(`duplicate corpus id ${spec.id}`);
    ids.set(spec.id, spec.sourceIdentity);
    const priorFile = files.get(spec.file);
    if (priorFile) throw new Error(`duplicate corpus file ${spec.file}`);
    files.set(spec.file, spec.sourceIdentity);
  }

  const groups = new Map<string, CorpusSpecRecord[]>();
  for (const spec of declared) {
    const group = groups.get(spec.sourceIdentity) ?? [];
    group.push(spec);
    groups.set(spec.sourceIdentity, group);
  }
  const specs: CorpusSpecRecord[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => stableCompare(a.id, b.id) || stableCompare(a.file, b.file));
    const canonical = group[0];
    if (!canonical) continue;
    const expectedQuarantine = quarantineKey(canonical);
    for (const alias of group.slice(1)) {
      if (quarantineKey(alias) !== expectedQuarantine) {
        throw new Error(`aliases for ${canonical.sourceIdentity} disagree on quarantine policy`);
      }
    }
    specs.push({
      ...canonical,
      aliases: group.slice(1).map((alias) => ({
        id: alias.id,
        name: alias.name,
        file: alias.file,
        category: alias.category,
      })),
    });
  }
  specs.sort((a, b) => stableCompare(a.id, b.id));
  const normalized = specs.map(({ sourceIdentity: _sourceIdentity, ...spec }) => spec);
  return {
    format: 1,
    dataset,
    updated,
    root,
    manifestPath: relative(root, absoluteManifest) || absoluteManifest,
    manifestSha256: sha256(text),
    datasetSha256: sha256(canonicalJson({ format: 1, dataset, specs: normalized })),
    declared: declared.length,
    unique: specs.length,
    aliasCount: declared.length - specs.length,
    specs,
  };
}

export function corpusDatasetEvidence(registry: CorpusRegistry): CorpusDatasetEvidence {
  const quarantined: CorpusDatasetEvidence["quarantined"] = [];
  for (const spec of registry.specs) {
    for (const stage of ["compile", "localConformance"] as const) {
      const item = spec.quarantine[stage];
      if (item) quarantined.push({ id: spec.id, stage, ...item });
    }
  }
  return {
    format: 1,
    dataset: registry.dataset,
    manifestSha256: registry.manifestSha256,
    datasetSha256: registry.datasetSha256,
    declared: registry.declared,
    unique: registry.unique,
    aliasCount: registry.aliasCount,
    quarantined,
  };
}

export function sha256Bytes(value: string | Uint8Array): string {
  return sha256(value);
}

export function sha256Canonical(value: unknown): string {
  return sha256(canonicalJson(value));
}

export function corpusPolicySha256(registry: CorpusRegistry, stage: CorpusStage): string {
  return sha256Canonical(registry.specs.map((spec) => ({
    id: spec.id,
    gate: spec.gates[stage],
    quarantine: spec.quarantine[stage],
  })));
}

export function corpusMembersSha256(ids: string[]): string {
  return sha256Canonical([...ids].sort(stableCompare));
}
