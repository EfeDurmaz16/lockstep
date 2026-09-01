import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { canonicalJson, sha256Bytes, sha256Canonical } from "./corpus-registry.js";
import { atomicWriteGenerated, readRegularFileWithin } from "./safe-write.js";

export const APIS_GURU_LIST_URL = "https://api.apis.guru/v2/list.json";
export const APIS_GURU_CENSUS_SELECTION = "preferred-json-v1" as const;
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const USER_AGENT = "lockstep-corpus/1 (+https://github.com/EfeDurmaz16/lockstep)";

export interface ApisGuruCensusEntry {
  apiId: string;
  preferredVersion: string;
  documentUrl: string;
  openapiVersion: string;
  updated: string;
}

export interface ApisGuruCensusLock {
  format: 1;
  source: {
    kind: "apis-guru-list";
    url: typeof APIS_GURU_LIST_URL;
    bytes: number;
    rawSha256: string;
  };
  selection: typeof APIS_GURU_CENSUS_SELECTION;
  snapshotSha256: string;
  entriesSha256: string;
  apiCount: number;
  uniqueDocumentUrls: number;
  duplicateUrlCount: number;
  entries: ApisGuruCensusEntry[];
}

export interface ApisGuruCensusReport {
  mode: "offline-lock" | "live-refresh";
  path: string;
  sourceUrl: typeof APIS_GURU_LIST_URL;
  sourceBytes: number;
  sourceSha256: string;
  sourceObserved: boolean;
  snapshotSha256: string;
  entriesSha256: string;
  apiCount: number;
  uniqueDocumentUrls: number;
  duplicateUrlCount: number;
  changes?: {
    added: string[];
    removed: string[];
    changed: string[];
  };
  updated: boolean;
  ok: boolean;
}

export interface ApisGuruCensusOptions {
  root?: string;
  updateLock?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  acceptRemovals?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${label} must be a non-empty string`);
  return value;
}

function positiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return value;
}

function digest(value: unknown, label: string): string {
  const result = requiredString(value, label);
  if (!/^[a-f0-9]{64}$/.test(result)) throw new Error(`${label} must be a lowercase SHA-256 digest`);
  return result;
}

function rejectUnknown(record: Record<string, unknown>, known: readonly string[], label: string): void {
  const allowed = new Set(known);
  const unknown = Object.keys(record).find((key) => !allowed.has(key));
  if (unknown) throw new Error(`${label} has unknown field ${unknown}`);
}

function identity(value: unknown, label: string): string {
  const result = requiredString(value, label);
  if (/[\u0000-\u001f\u007f]/.test(result)) throw new Error(`${label} must be a non-empty printable string`);
  return result;
}

function stableCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function documentUrl(value: unknown, label: string): string {
  const raw = requiredString(value, label);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label} must be an absolute APIs.guru HTTPS URL`);
  }
  if (
    parsed.origin !== "https://api.apis.guru"
    || parsed.username
    || parsed.password
    || parsed.search
    || parsed.hash
    || !parsed.pathname.startsWith("/v2/specs/")
    || !parsed.pathname.endsWith(".json")
  ) {
    throw new Error(`${label} must be a credential-free APIs.guru JSON document URL`);
  }
  return parsed.toString();
}

export function parseApisGuruList(bytes: Uint8Array): ApisGuruCensusEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch (error) {
    throw new Error(`APIs.guru list is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed) || !Object.keys(parsed).length) throw new Error("APIs.guru list must be a non-empty object");
  const entries: ApisGuruCensusEntry[] = [];
  for (const [rawId, value] of Object.entries(parsed)) {
    const apiId = identity(rawId, "APIs.guru apiId");
    if (!isRecord(value)) throw new Error(`${apiId} must be an object`);
    const preferredVersion = requiredString(value.preferred, `${apiId}.preferred`);
    if (!isRecord(value.versions)) throw new Error(`${apiId}.versions must be an object`);
    const preferred = value.versions[preferredVersion];
    if (!isRecord(preferred)) throw new Error(`${apiId}.versions is missing preferred version ${preferredVersion}`);
    entries.push({
      apiId,
      preferredVersion,
      documentUrl: documentUrl(preferred.swaggerUrl, `${apiId}.versions.${preferredVersion}.swaggerUrl`),
      openapiVersion: requiredString(preferred.openapiVer, `${apiId}.versions.${preferredVersion}.openapiVer`),
      updated: requiredString(preferred.updated, `${apiId}.versions.${preferredVersion}.updated`),
    });
  }
  entries.sort((a, b) => stableCompare(a.apiId, b.apiId));
  return entries;
}

export function createApisGuruCensusLock(bytes: Uint8Array): ApisGuruCensusLock {
  const entries = parseApisGuruList(bytes);
  const urls = new Set(entries.map((entry) => entry.documentUrl));
  const source: ApisGuruCensusLock["source"] = {
    kind: "apis-guru-list",
    url: APIS_GURU_LIST_URL,
    bytes: bytes.byteLength,
    rawSha256: sha256Bytes(bytes),
  };
  return {
    format: 1,
    source,
    selection: APIS_GURU_CENSUS_SELECTION,
    snapshotSha256: sha256Canonical({ source, selection: APIS_GURU_CENSUS_SELECTION, entries }),
    entriesSha256: sha256Canonical(entries),
    apiCount: entries.length,
    uniqueDocumentUrls: urls.size,
    duplicateUrlCount: entries.length - urls.size,
    entries,
  };
}

function parseEntry(value: unknown, index: number): ApisGuruCensusEntry {
  const label = `entries[${index}]`;
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  rejectUnknown(value, ["apiId", "preferredVersion", "documentUrl", "openapiVersion", "updated"], label);
  return {
    apiId: identity(value.apiId, `${label}.apiId`),
    preferredVersion: requiredString(value.preferredVersion, `${label}.preferredVersion`),
    documentUrl: documentUrl(value.documentUrl, `${label}.documentUrl`),
    openapiVersion: requiredString(value.openapiVersion, `${label}.openapiVersion`),
    updated: requiredString(value.updated, `${label}.updated`),
  };
}

export function parseApisGuruCensusLock(text: string): ApisGuruCensusLock {
  const raw = JSON.parse(text) as unknown;
  if (!isRecord(raw)) throw new Error("APIs.guru census lock must be an object");
  rejectUnknown(raw, ["format", "source", "selection", "snapshotSha256", "entriesSha256", "apiCount", "uniqueDocumentUrls", "duplicateUrlCount", "entries"], "APIs.guru census lock");
  if (raw.format !== 1) throw new Error("APIs.guru census lock format must be 1");
  if (!isRecord(raw.source)) throw new Error("source must be an object");
  rejectUnknown(raw.source, ["kind", "url", "bytes", "rawSha256"], "source");
  if (raw.source.kind !== "apis-guru-list") throw new Error("source.kind must be apis-guru-list");
  if (raw.source.url !== APIS_GURU_LIST_URL) throw new Error(`source.url must be ${APIS_GURU_LIST_URL}`);
  if (raw.selection !== APIS_GURU_CENSUS_SELECTION) {
    throw new Error(`selection must be ${APIS_GURU_CENSUS_SELECTION}`);
  }
  if (!Array.isArray(raw.entries) || !raw.entries.length) throw new Error("entries must be a non-empty array");
  const entries = raw.entries.map(parseEntry);
  const sorted = [...entries].sort((a, b) => stableCompare(a.apiId, b.apiId));
  if (canonicalJson(entries) !== canonicalJson(sorted)) throw new Error("entries must be sorted by apiId");
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.apiId)) throw new Error(`duplicate APIs.guru apiId ${entry.apiId}`);
    ids.add(entry.apiId);
  }
  const urls = new Set(entries.map((entry) => entry.documentUrl));
  const entriesSha256 = digest(raw.entriesSha256, "entriesSha256");
  if (entriesSha256 !== sha256Canonical(entries)) throw new Error("entriesSha256 does not match entries");
  const source: ApisGuruCensusLock["source"] = {
    kind: "apis-guru-list",
    url: APIS_GURU_LIST_URL,
    bytes: positiveInteger(raw.source.bytes, "source.bytes"),
    rawSha256: digest(raw.source.rawSha256, "source.rawSha256"),
  };
  const snapshotSha256 = digest(raw.snapshotSha256, "snapshotSha256");
  if (snapshotSha256 !== sha256Canonical({ source, selection: APIS_GURU_CENSUS_SELECTION, entries })) {
    throw new Error("snapshotSha256 does not bind source, selection, and entries");
  }
  const apiCount = positiveInteger(raw.apiCount, "apiCount");
  const uniqueDocumentUrls = positiveInteger(raw.uniqueDocumentUrls, "uniqueDocumentUrls");
  const duplicateUrlCount = raw.duplicateUrlCount;
  if (typeof duplicateUrlCount !== "number" || !Number.isSafeInteger(duplicateUrlCount) || duplicateUrlCount < 0) {
    throw new Error("duplicateUrlCount must be a non-negative integer");
  }
  if (apiCount !== entries.length) throw new Error("apiCount does not match entries");
  if (uniqueDocumentUrls !== urls.size) throw new Error("uniqueDocumentUrls does not match entries");
  if (duplicateUrlCount !== entries.length - urls.size) throw new Error("duplicateUrlCount does not match entries");
  return {
    format: 1,
    source,
    selection: APIS_GURU_CENSUS_SELECTION,
    snapshotSha256,
    entriesSha256,
    apiCount,
    uniqueDocumentUrls,
    duplicateUrlCount,
    entries,
  };
}

export function formatApisGuruCensusLock(lock: ApisGuruCensusLock): string {
  const lines = [
    "{",
    '  "format": 1,',
    `  "source": ${JSON.stringify(lock.source)},`,
    `  "selection": ${JSON.stringify(lock.selection)},`,
    `  "snapshotSha256": ${JSON.stringify(lock.snapshotSha256)},`,
    `  "entriesSha256": ${JSON.stringify(lock.entriesSha256)},`,
    `  "apiCount": ${lock.apiCount},`,
    `  "uniqueDocumentUrls": ${lock.uniqueDocumentUrls},`,
    `  "duplicateUrlCount": ${lock.duplicateUrlCount},`,
    '  "entries": [',
    ...lock.entries.map((entry, index) => `    ${JSON.stringify(entry)}${index === lock.entries.length - 1 ? "" : ","}`),
    "  ]",
    "}",
    "",
  ];
  return lines.join("\n");
}

function report(
  path: string,
  lock: ApisGuruCensusLock,
  mode: ApisGuruCensusReport["mode"],
  updated: boolean,
  changes?: ApisGuruCensusReport["changes"],
): ApisGuruCensusReport {
  return {
    mode,
    path,
    sourceUrl: lock.source.url,
    sourceBytes: lock.source.bytes,
    sourceSha256: lock.source.rawSha256,
    sourceObserved: mode === "live-refresh",
    snapshotSha256: lock.snapshotSha256,
    entriesSha256: lock.entriesSha256,
    apiCount: lock.apiCount,
    uniqueDocumentUrls: lock.uniqueDocumentUrls,
    duplicateUrlCount: lock.duplicateUrlCount,
    changes,
    updated,
    ok: true,
  };
}

async function download(options: ApisGuruCensusOptions): Promise<Buffer> {
  const response = await (options.fetchImpl ?? fetch)(APIS_GURU_LIST_URL, {
    headers: {
      accept: "application/json",
      "user-agent": USER_AGENT,
    },
    redirect: "manual",
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`APIs.guru list returned HTTP ${response.status}`);
  if (response.url && response.url !== APIS_GURU_LIST_URL) throw new Error("APIs.guru list redirected");
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const declared = response.headers.get("content-length");
  if (declared && Number(declared) > maxBytes) throw new Error(`content-length ${declared} exceeds ${maxBytes} bytes`);
  if (!response.body) throw new Error("APIs.guru list response has no body");
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`${total} bytes exceeds ${maxBytes} byte limit`);
      }
      chunks.push(Buffer.from(chunk.value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export async function runApisGuruCensus(lockPath: string, options: ApisGuruCensusOptions = {}): Promise<ApisGuruCensusReport> {
  const root = resolve(options.root ?? process.cwd());
  if (!options.updateLock) {
    const text = readRegularFileWithin(root, lockPath, "APIs.guru census lock").toString("utf8");
    return report(lockPath, parseApisGuruCensusLock(text), "offline-lock", false);
  }
  const existingText = existsSync(resolve(root, lockPath))
    ? readRegularFileWithin(root, lockPath, "APIs.guru census lock").toString("utf8")
    : undefined;
  const existingLock = existingText === undefined ? undefined : parseApisGuruCensusLock(existingText);
  const bytes = await download(options);
  const lock = createApisGuruCensusLock(bytes);
  const text = formatApisGuruCensusLock(lock);
  const prior = new Map(existingLock?.entries.map((entry) => [entry.apiId, entry]));
  const next = new Map(lock.entries.map((entry) => [entry.apiId, entry]));
  const changes: ApisGuruCensusReport["changes"] = {
    added: lock.entries.filter((entry) => !prior.has(entry.apiId)).map((entry) => entry.apiId),
    removed: existingLock?.entries.filter((entry) => !next.has(entry.apiId)).map((entry) => entry.apiId) ?? [],
    changed: lock.entries
      .filter((entry) => {
        const before = prior.get(entry.apiId);
        return before !== undefined && canonicalJson(before) !== canonicalJson(entry);
      })
      .map((entry) => entry.apiId),
  };
  if (changes.removed.length && !options.acceptRemovals) {
    throw new Error(`APIs.guru census removed ${changes.removed.length} API identities; review the diff and rerun with --accept-removals`);
  }
  if (existingText !== text) atomicWriteGenerated(root, lockPath, text);
  return report(lockPath, lock, "live-refresh", existingText !== text, changes);
}

export function formatApisGuruCensus(reportValue: ApisGuruCensusReport): string {
  return [
    "APIs.guru preferred census",
    `  APIs ${reportValue.apiCount}  unique document URLs ${reportValue.uniqueDocumentUrls}  duplicate URLs ${reportValue.duplicateUrlCount}`,
    `  source ${reportValue.sourceBytes} bytes  sha256 ${reportValue.sourceSha256}`,
    `  source ${reportValue.sourceObserved ? "observed during live refresh" : "not observed; lock validated offline"}`,
    `  snapshot sha256 ${reportValue.snapshotSha256}`,
    `  entries sha256 ${reportValue.entriesSha256}`,
    reportValue.changes
      ? `  changes +${reportValue.changes.added.length} -${reportValue.changes.removed.length} ~${reportValue.changes.changed.length}`
      : "  changes not compared; rerun with --update-lock to compare against APIs.guru",
    `  lock ${reportValue.updated ? "updated" : "verified"} ${reportValue.path}`,
    "  result PASS",
    "",
  ].join("\n");
}
