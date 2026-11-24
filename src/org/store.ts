/**
 * The fact store: every value the org readers fetched (a listing, a tree, a file, a registry answer, a
 * tag list, a commit list), keyed so a later run or a later tier can reuse it without the network.
 *
 * Keys that name a sha or a version never expire. Listings, tags and plain HTTP answers live 24 hours,
 * package answers 6 hours. A snapshot holds everything read or written in one run, so a run replays
 * offline from the snapshot alone: no git and no network. Offline, a miss throws OfflineMiss, which the
 * command reports as "not in the snapshot".
 *
 * A failure (a network error, a 5xx) that a reader went on from is kept with putFailure, so a recorded run
 * replays it the same way. A live run never reads a failure back: get() treats it as a miss and the reader
 * asks again.
 *
 * Disk layout: <dir>/v1/<kind>/<first 2 hex of the key hash>/<sha256 of the key JSON>.json, each file
 * { key, storedAt, etag?, value }. The org command passes <workspace root>/facts as dir.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256Bytes } from "../corpus-registry.js";
import type { PackageSystem } from "./types.js";

export type StoreKey =
  | { kind: "tree"; repo: string; sha: string }
  | { kind: "file"; repo: string; sha: string; path: string }
  /** fingerprint, manifests, classification */
  | { kind: "repo-facts"; repo: string; sha: string }
  /** where a recorded run stopped and what it did not read; read back only offline */
  | { kind: "run"; run: string }
  | { kind: "pkg-version"; system: PackageSystem; name: string; version: string }
  /** time to live 6 hours */
  | { kind: "pkg"; system: PackageSystem; name: string }
  /** time to live 24 hours; keeps the ETag */
  | { kind: "listing"; login: string }
  /** time to live 24 hours; for compare, profile, pages and one listing page */
  | { kind: "http"; url: string }
  /** time to live 24 hours; the remote's tags, peeled */
  | { kind: "tags"; repo: string }
  /**
   * immutable: the commits after base up to head, with the paths each changed. `graph` names the walk over the
   * whole commit graph; an entry from the earlier shallow walk (no `graph`), which lost commits of merged
   * branches, is not read.
   */
  | { kind: "commits"; repo: string; base: string; head: string; graph: true };

export interface StoredFact<T> {
  value: T;
  storedAt: string;
  etag?: string;
  /** False when the time to live has passed. Offline, a stale entry is still returned. */
  fresh: boolean;
  /** Kept by putFailure. Only an offline store returns one. */
  failed?: true;
}

export interface FactStore {
  /** "" for a store that lives in memory only. */
  readonly dir: string;
  readonly offline: boolean;
  /** Offline, a miss throws OfflineMiss. Online, a miss is undefined. */
  get<T>(key: StoreKey): StoredFact<T> | undefined;
  put<T>(key: StoreKey, value: T, etag?: string): void;
  /** Keeps a failure the reader went on from, for a replay. A live get() treats it as a miss. */
  putFailure<T>(key: StoreKey, value: T): void;
  /** Everything read or written in this run, as one JSON document (for `--record`). */
  snapshot(): FactSnapshot;
}

export interface FactSnapshotEntry {
  key: StoreKey;
  storedAt: string;
  etag?: string;
  failed?: true;
  value: unknown;
}

export interface FactSnapshot {
  schema: "lockstep.fact-store/v1";
  entries: FactSnapshotEntry[];
}

export class OfflineMiss extends Error {
  readonly key: StoreKey;
  constructor(key: StoreKey) {
    super(`not in the snapshot: ${describeStoreKey(key)}`);
    this.name = "OfflineMiss";
    this.key = key;
  }
}

const HOUR = 3_600_000;

/** Time to live in milliseconds; undefined means the value never expires. */
export function storeKeyTtl(key: StoreKey): number | undefined {
  switch (key.kind) {
    case "pkg":
      return 6 * HOUR;
    case "listing":
    case "http":
    case "tags":
      return 24 * HOUR;
    default:
      return undefined;
  }
}

/** One line a person can read: "file jotform/jotform-api-nodejs@2d5f235 package.json". */
export function describeStoreKey(key: StoreKey): string {
  switch (key.kind) {
    case "tree":
    case "repo-facts":
      return `${key.kind} ${key.repo}@${key.sha.slice(0, 12)}`;
    case "file":
      return `file ${key.repo}@${key.sha.slice(0, 12)} ${key.path}`;
    case "pkg-version":
      return `pkg-version ${key.system}:${key.name}@${key.version}`;
    case "pkg":
      return `pkg ${key.system}:${key.name}`;
    case "listing":
      return `listing ${key.login}`;
    case "http":
      return `http ${key.url}`;
    case "tags":
      return `tags ${key.repo}`;
    case "commits":
      return `commits ${key.repo} ${key.base}..${key.head.slice(0, 12)}`;
    case "run":
      return `run ${key.run}`;
  }
}

function keyText(key: StoreKey): string {
  return canonicalJson(key);
}

function isFresh(key: StoreKey, storedAt: string, now: Date): boolean {
  const ttl = storeKeyTtl(key);
  if (ttl === undefined) return true;
  const at = Date.parse(storedAt);
  return Number.isFinite(at) && now.getTime() - at < ttl;
}

interface Entry {
  key: StoreKey;
  storedAt: string;
  etag?: string;
  failed?: true;
  value: unknown;
}

function isStoreEntry(value: unknown): value is Entry {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.key === "object" && record.key !== null && typeof (record.key as Record<string, unknown>).kind === "string" && typeof record.storedAt === "string" && "value" in record;
}

/**
 * The shared core: an in-memory map, or a directory. A store on disk keeps no value in memory: every get reads its
 * file again, and the touched set holds keys only, so a run that reads hundreds of trees and file bodies (datadog:
 * five copies of a 10.8 MB OpenAPI file) does not hold them all until the process exits. A store with no directory
 * (a snapshot replay, the routes/registry.ts shim) has nowhere else to keep them.
 */
function storeOver(options: { dir: string; offline: boolean; now: () => Date; seed?: Iterable<Entry> }): FactStore {
  const memory = new Map<string, Entry>();
  const touched = new Map<string, StoreKey>();
  for (const entry of options.seed ?? []) memory.set(keyText(entry.key), entry);
  const entryPath = (text: string, key: StoreKey): string => {
    const hash = sha256Bytes(text);
    return join(options.dir, "v1", key.kind, hash.slice(0, 2), `${hash}.json`);
  };
  const loadEntry = (text: string, key: StoreKey): Entry | undefined => {
    if (!options.dir) return memory.get(text);
    const path = entryPath(text, key);
    if (!existsSync(path)) return undefined;
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (!isStoreEntry(parsed) || keyText(parsed.key) !== text) return undefined;
      return parsed;
    } catch {
      return undefined;
    }
  };
  /** One entry into memory, the touched set and, for a store on disk, its file. */
  const write = (key: StoreKey, value: unknown, etag: string | undefined, failed: boolean): void => {
    if (options.offline) return;
    const text = keyText(key);
    // JSON round trip: what is stored is exactly what a snapshot replays.
    const entry: Entry = { key, storedAt: options.now().toISOString(), ...(etag !== undefined ? { etag } : {}), ...(failed ? { failed: true as const } : {}), value: JSON.parse(JSON.stringify(value ?? null)) as unknown };
    touched.set(text, key);
    if (!options.dir) {
      memory.set(text, entry);
      return;
    }
    const path = entryPath(text, key);
    mkdirSync(join(path, ".."), { recursive: true });
    const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify(entry)}\n`);
    renameSync(tmp, path);
  };
  return {
    dir: options.dir,
    offline: options.offline,
    get<T>(key: StoreKey): StoredFact<T> | undefined {
      const text = keyText(key);
      const entry = loadEntry(text, key);
      if (!entry) {
        if (options.offline) throw new OfflineMiss(key);
        return undefined;
      }
      // A live run asks again after a failure; only a replay reads it back.
      if (entry.failed && !options.offline) return undefined;
      touched.set(text, key);
      return { value: entry.value as T, storedAt: entry.storedAt, ...(entry.etag !== undefined ? { etag: entry.etag } : {}), fresh: isFresh(key, entry.storedAt, options.now()), ...(entry.failed ? { failed: true as const } : {}) };
    },
    put<T>(key: StoreKey, value: T, etag?: string): void {
      write(key, value, etag, false);
    },
    putFailure<T>(key: StoreKey, value: T): void {
      write(key, value, undefined, true);
    },
    snapshot(): FactSnapshot {
      const entries = [...touched]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .flatMap(([text, key]) => {
          const entry = loadEntry(text, key);
          return entry ? [{ ...entry }] : [];
        });
      return { schema: "lockstep.fact-store/v1", entries };
    },
  };
}

/** A store on disk under `dir`. Offline, only what is already on disk is read. */
export function openFactStore(options: { dir: string; offline?: boolean; now: () => Date }): FactStore {
  return storeOver({ dir: options.dir, offline: options.offline ?? false, now: options.now });
}

/** A store that lives in memory only, for callers that keep nothing between runs (the routes/registry.ts shim). */
export function memoryFactStore(now: () => Date): FactStore {
  return storeOver({ dir: "", offline: false, now });
}

/** Loads a snapshot into an in-memory store that is offline. Throws when the document is not a snapshot. */
export function factStoreFromSnapshot(snapshot: unknown, now: () => Date): FactStore {
  if (typeof snapshot !== "object" || snapshot === null || (snapshot as Record<string, unknown>).schema !== "lockstep.fact-store/v1" || !Array.isArray((snapshot as Record<string, unknown>).entries)) {
    throw new Error("not a lockstep.fact-store/v1 snapshot");
  }
  const entries = ((snapshot as FactSnapshot).entries as unknown[]).filter(isStoreEntry);
  return storeOver({ dir: "", offline: true, now, seed: entries });
}

/**
 * The store read-through rule, in one place: a stored value is used when it is fresh, or always offline (where a
 * miss throws OfflineMiss); else `fetch` runs and its value is stored. When `failure` is given, an error of `fetch`
 * becomes that value, kept as a failure entry (a live run asks again, a replay reads it back); without it, the
 * error is thrown and nothing is stored, and the caller's caller decides (a repository that cannot be read is
 * listed in the run entry, so a replay does not read it again).
 */
export async function readThrough<T>(store: FactStore, key: StoreKey, fetch: () => Promise<T>, failure?: (error: unknown) => T): Promise<T> {
  const known = store.get<T>(key);
  if (known && (known.fresh || store.offline)) return known.value;
  let value: T;
  try {
    value = await fetch();
  } catch (error) {
    if (!failure) throw error;
    const failed = failure(error);
    store.putFailure(key, failed);
    return failed;
  }
  store.put(key, value);
  return value;
}
