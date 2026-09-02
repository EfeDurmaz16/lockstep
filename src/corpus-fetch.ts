import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  corpusDatasetEvidence,
  loadCorpusRegistry,
  sha256Bytes,
  sha256Canonical,
  type CorpusDatasetEvidence,
  type CorpusSpecRecord,
} from "./corpus-registry.js";
import {
  corpusLockEntry,
  corpusObjectRelativePath,
  formatCorpusLock,
  loadCorpusLock,
  type CorpusLock,
  type CorpusLockEntry,
} from "./corpus-lock.js";
import { atomicWriteGenerated, readRegularFileWithin, writeImmutableGenerated } from "./safe-write.js";

const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const USER_AGENT = "lockstep-corpus/1 (+https://github.com/EfeDurmaz16/lockstep)";

export interface CorpusFetchFailure {
  id: string;
  source: string;
  error: string;
}

export interface CorpusFetchReport {
  dataset: CorpusDatasetEvidence;
  lockPath: string;
  lockSha256?: string;
  inputSetSha256?: string;
  fetched: number;
  cached: number;
  local: number;
  verified: number;
  written: number;
  failures: CorpusFetchFailure[];
  lockUpdated: boolean;
  ok: boolean;
}

export interface CorpusFetchOptions {
  root?: string;
  lockPath: string;
  updateLock?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  /** Injectable immutable object writer for promotion fault tests. */
  writeObject?: typeof writeImmutableGenerated;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function download(
  spec: CorpusSpecRecord,
  options: Required<Pick<CorpusFetchOptions, "timeoutMs" | "maxBytes" | "fetchImpl">>,
): Promise<{ bytes: Buffer; entry: CorpusLockEntry }> {
  if (!spec.url) throw new Error(`${spec.id} has no remote URL`);
  const response = await options.fetchImpl(spec.url, {
    headers: {
      accept: "application/json, application/yaml, text/yaml, text/plain, */*",
      "user-agent": USER_AGENT,
    },
    signal: AbortSignal.timeout(options.timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const declared = response.headers.get("content-length");
  if (declared && Number(declared) > options.maxBytes) throw new Error(`content-length ${declared} exceeds ${options.maxBytes} bytes`);
  if (!response.body) throw new Error("response has no body");
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > options.maxBytes) {
        await reader.cancel();
        throw new Error(`${total} bytes exceeds ${options.maxBytes} byte limit`);
      }
      chunks.push(Buffer.from(chunk.value));
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, total);
  return { bytes, entry: corpusLockEntry(spec, bytes) };
}

function sameContent(expected: CorpusLockEntry, actual: CorpusLockEntry): boolean {
  return expected.id === actual.id
    && expected.sourceIdentity === actual.sourceIdentity
    && expected.file === actual.file
    && expected.bytes === actual.bytes
    && expected.rawSha256 === actual.rawSha256
    && expected.canonicalDocumentSha256 === actual.canonicalDocumentSha256;
}

/** Fetch every unique remote source and verify it against a content lock.
 * Default mode never admits changed bytes. --update-lock is an explicit corpus refresh. */
export async function fetchCorpus(manifestPath: string, options: CorpusFetchOptions): Promise<CorpusFetchReport> {
  const registry = loadCorpusRegistry(manifestPath, { root: options.root });
  const updateLock = options.updateLock === true;
  const current = updateLock ? undefined : loadCorpusLock(registry, options.lockPath);
  const expected = new Map(current?.lock.entries.map((entry) => [entry.id, entry]));
  const entries: CorpusLockEntry[] = [];
  const failures: CorpusFetchFailure[] = [];
  let fetched = 0;
  let cached = 0;
  let local = 0;
  let verified = 0;
  let written = 0;
  const staging = mkdtempSync(join(tmpdir(), "lockstep-corpus-fetch-"));
  const staged = new Map<string, string>();
  const fetchOptions = {
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
    fetchImpl: options.fetchImpl ?? fetch,
  };
  const writeObject = options.writeObject ?? writeImmutableGenerated;

  try {
    for (const spec of registry.specs) {
      try {
        let bytes: Buffer;
        let entry: CorpusLockEntry;
        let promote = false;
        if (spec.url) {
          const locked = expected.get(spec.id);
          const objectRel = locked ? corpusObjectRelativePath(locked) : undefined;
          if (!updateLock && locked && objectRel && existsSync(join(registry.root, objectRel))) {
            bytes = readRegularFileWithin(registry.root, objectRel, `corpus object ${spec.id}`);
            entry = corpusLockEntry(spec, bytes);
            if (!sameContent(locked, entry)) throw new Error(`immutable corpus object ${locked.rawSha256} is corrupt`);
            cached += 1;
          } else if (!updateLock && locked && existsSync(join(registry.root, spec.file))) {
            const legacyBytes = readRegularFileWithin(registry.root, spec.file, `legacy corpus cache ${spec.id}`);
            const legacyEntry = corpusLockEntry(spec, legacyBytes);
            if (sameContent(locked, legacyEntry)) {
              bytes = legacyBytes;
              entry = legacyEntry;
              cached += 1;
              promote = true;
            } else {
              const result = await download(spec, fetchOptions);
              bytes = result.bytes;
              entry = result.entry;
              fetched += 1;
              promote = true;
            }
          } else {
            const result = await download(spec, fetchOptions);
            bytes = result.bytes;
            entry = result.entry;
            fetched += 1;
            promote = true;
          }
        } else {
          if (!existsSync(join(registry.root, spec.file))) throw new Error(`local fixture ${spec.file} is missing`);
          bytes = readRegularFileWithin(registry.root, spec.file, `corpus fixture ${spec.id}`);
          entry = corpusLockEntry(spec, bytes);
          local += 1;
        }
        entries.push(entry);
        if (!updateLock) {
          const locked = expected.get(spec.id);
          if (!locked) throw new Error("missing from corpus lock");
          if (!sameContent(locked, entry)) {
            throw new Error(`content changed: expected ${locked.rawSha256}, received ${entry.rawSha256}`);
          }
        }
        verified += 1;
        if (spec.url && promote) {
          const stagedPath = join(staging, spec.id);
          writeFileSync(stagedPath, bytes, { flag: "wx" });
          staged.set(spec.id, stagedPath);
        }
      } catch (error) {
        failures.push({ id: spec.id, source: spec.url ?? spec.file, error: errorMessage(error) });
      }
    }

    entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    if (updateLock) {
      const rawOwners = new Map<string, string>();
      const canonicalOwners = new Map<string, string>();
      for (const entry of entries) {
        const rawOwner = rawOwners.get(entry.rawSha256);
        const canonicalOwner = canonicalOwners.get(entry.canonicalDocumentSha256);
        if (rawOwner) failures.push({ id: entry.id, source: entry.sourceIdentity, error: `identical bytes to ${rawOwner}; declare one canonical source` });
        else rawOwners.set(entry.rawSha256, entry.id);
        if (canonicalOwner && !rawOwner) {
          failures.push({ id: entry.id, source: entry.sourceIdentity, error: `same canonical OpenAPI document as ${canonicalOwner}; declare one canonical source` });
        } else if (!canonicalOwner) {
          canonicalOwners.set(entry.canonicalDocumentSha256, entry.id);
        }
      }
    }
    let lockUpdated = false;
    let lockSha256 = current ? sha256Bytes(current.text) : undefined;
    let inputSetSha256 = current?.lock.inputSetSha256;
    if (failures.length === 0 && verified === registry.specs.length) {
      for (const entry of entries) {
        const stagedPath = staged.get(entry.id);
        if (!stagedPath) continue;
        try {
          writeObject(
            registry.root,
            corpusObjectRelativePath(entry),
            readFileSync(stagedPath),
            `immutable corpus object ${entry.rawSha256} changed`,
          );
          written += 1;
        } catch (error) {
          failures.push({ id: entry.id, source: entry.sourceIdentity, error: errorMessage(error) });
        }
      }
      if (updateLock && failures.length === 0) {
        const lock: CorpusLock = {
          format: 1,
          dataset: registry.dataset,
          datasetSha256: registry.datasetSha256,
          inputSetSha256: sha256Canonical(entries),
          entries,
        };
        const text = formatCorpusLock(lock);
        atomicWriteGenerated(registry.root, options.lockPath, text);
        lockSha256 = sha256Bytes(text);
        inputSetSha256 = lock.inputSetSha256;
        lockUpdated = true;
      }
    }
    const ok = failures.length === 0 && verified === registry.specs.length && (!updateLock || lockUpdated);
    return {
      dataset: corpusDatasetEvidence(registry),
      lockPath: options.lockPath,
      lockSha256,
      inputSetSha256,
      fetched,
      cached,
      local,
      verified,
      written,
      failures,
      lockUpdated,
      ok,
    };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function formatCorpusFetch(report: CorpusFetchReport): string {
  const lines = [
    `CORPUS FETCH ${report.dataset.dataset}`,
    `  declared ${report.dataset.declared}  unique ${report.dataset.unique}  aliases ${report.dataset.aliasCount}`,
    `  fetched ${report.fetched}  cached ${report.cached}  local ${report.local}  verified ${report.verified}  written ${report.written}`,
    `  lock ${report.lockUpdated ? "updated" : "verified"} ${report.lockSha256 ?? "missing"}`,
  ];
  for (const failure of report.failures) lines.push(`  FAIL ${failure.id}: ${failure.error}`);
  lines.push(`  result ${report.ok ? "PASS" : "FAIL"}`);
  return `${lines.join("\n")}\n`;
}
