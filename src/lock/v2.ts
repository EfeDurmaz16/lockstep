/**
 * Lock format 2 (design-pr3 3.11 and 4.17): what a kit pins so a regeneration
 * never renames an established symbol. One unit per operation, type and
 * namespace of the ClientModel, with one pinned spelling per target, the
 * contract digest that decides whether polished docs are reused, and the docs.
 *
 * This stage holds the types, the file name, the format number and the empty
 * lock. Parsing, formatting, lockFrom, the v1 migration and readLockFile are
 * stage m2-kit's. The unit key is decided in src/client/units.ts (planClient
 * reads the lock by it, and this module will import planClient to migrate a
 * v1 lock, so the key cannot live here without a value cycle); it is
 * re-exported here as a type.
 */
import type { TargetId } from "../client/targets/registry.js";
import type { UnitKey } from "../client/units.js";
import type { OperationKey } from "../match/key.js";
import type { Digest } from "../source/document.js";

export type { UnitKey } from "../client/units.js";

export const LOCKFILE_NAME = "lockstep.lock";
export const LOCK_FORMAT = 2 as const;

/** Unchanged from lock format 1. */
export interface LockDocs { summary?: string; description?: string; params?: Record<string, string>; returns?: string; example?: string }

export interface LockUnitV2 {
  kind: "operation" | "type" | "namespace";
  key: UnitKey;
  /** contractDigest of the node when the unit was written. Decides polish reuse. */
  contract: Digest;
  /** Canonical resource chain and verb, so a pin survives a target profile change. */
  canonical?: { resourcePath: string[]; verb: string[] };
  /** One pinned spelling per target. All six for an operation that every target emits. */
  symbols: Partial<Record<TargetId, { name: string; path: string[] }>>;
  pager?: Partial<Record<TargetId, string>>;
  /** Operation units: where it was when it was pinned, so a path rename with the same operationId is recognized. */
  route?: OperationKey;
  docs?: LockDocs;
  polishVersion: string;
  modelId: string;
  promptHash: string;
}

export interface LockV2 {
  format: typeof LOCK_FORMAT;
  graph: Digest;
  polishVersion: string;
  modelId: string;
  promptHash: string;
  units: Record<UnitKey, LockUnitV2>;
}

/** The digest an empty lock records: no graph was planned yet. sha256 of no bytes. */
const NO_GRAPH: Digest = "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** A lock with no unit, written before the first generation. */
export function emptyLock(): LockV2 {
  return { format: LOCK_FORMAT, graph: NO_GRAPH, polishVersion: "", modelId: "", promptHash: "", units: {} };
}
