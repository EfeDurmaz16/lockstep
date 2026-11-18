// labels.lock.json: the sha256 of every truth file under bench/data/labels. Truth is read only
// through a verified lock, so a label edited without the lock moving (and, for wire files, without
// a new case id) is caught before anything is scored. corpusHash is the hash of the lock's file
// list: no clock time, no machine path, so the same labels always give the same hash.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataPath, listFiles, sha256 } from "../core/paths.js";

export const LABELS_LOCK = "labels.lock.json";
/** Files under bench/data/labels that are not truth: the lock itself and the procedure text. */
const NOT_TRUTH = new Set([LABELS_LOCK, "README.md"]);

export interface LabelsLock {
  schema: "bench.labels-lock/v1";
  corpusHash: string;
  files: Record<string, string>;
}

export function labelsDir(root?: string): string {
  return dataPath("labels", root);
}

/** sha256 per truth file, sorted by path, "/" separators. */
export function hashLabels(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of listFiles(dir)) {
    if (NOT_TRUTH.has(file)) continue;
    out[file] = sha256(readFileSync(join(dir, file)));
  }
  return out;
}

export function corpusHashOf(files: Record<string, string>): string {
  return sha256(
    Object.keys(files)
      .sort()
      .map((file) => `${file}\0${files[file]}`)
      .join("\n"),
  );
}

export function buildLock(dir: string): LabelsLock {
  const files = hashLabels(dir);
  return { schema: "bench.labels-lock/v1", corpusHash: corpusHashOf(files), files };
}

export function writeLock(dir: string): LabelsLock {
  const lock = buildLock(dir);
  writeFileSync(join(dir, LABELS_LOCK), `${JSON.stringify(lock, null, 2)}\n`);
  return lock;
}

export function readLock(dir: string): LabelsLock | undefined {
  const path = join(dir, LABELS_LOCK);
  if (!existsSync(path)) return undefined;
  const lock = JSON.parse(readFileSync(path, "utf8")) as LabelsLock;
  if (lock.schema !== "bench.labels-lock/v1") throw new Error(`${path}: schema must be bench.labels-lock/v1`);
  return lock;
}

export interface LockCheck {
  ok: boolean;
  corpusHash: string;
  changed: string[];
  added: string[];
  removed: string[];
}

/** Compare the files on disk with the lock. Any difference is not ok. */
export function verifyLock(dir: string): LockCheck {
  const lock = readLock(dir);
  const now = hashLabels(dir);
  if (!lock) return { ok: false, corpusHash: corpusHashOf(now), changed: [], added: Object.keys(now), removed: [] };
  const changed = Object.keys(now).filter((file) => lock.files[file] !== undefined && lock.files[file] !== now[file]);
  const added = Object.keys(now).filter((file) => lock.files[file] === undefined);
  const removed = Object.keys(lock.files).filter((file) => now[file] === undefined);
  const hashOk = corpusHashOf(lock.files) === lock.corpusHash;
  return { ok: hashOk && !changed.length && !added.length && !removed.length, corpusHash: lock.corpusHash, changed, added, removed };
}
