/**
 * The only writer of .lockstep/release.json (design-pr8 2.8, 3.11). `bump --write` decides a release from a
 * ChangeSet and records it here; CHANGELOG.md and MIGRATION.md are renders generateKit writes from this file,
 * and nothing reads them back.
 *
 * Idempotent per (base spec digest, head spec digest): a rerun on the same pair replaces its own entry, and
 * writes nothing when the entry it would write is the one already there ("Already bumped"). A newer push of
 * the same change (the newest entry has this base and another head: a pull request whose diff grew or shrank)
 * replaces that entry, decided again from the same base, so an unreleased version never stacks on itself.
 * The date comes from the caller (runtime.now()), never from a clock in here.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChangeSet } from "../change/model.js";
import { canonicalJson } from "../corpus-registry.js";
import { atomicWriteGenerated } from "../safe-write.js";
import { contentDigest } from "../source/document.js";
import { changeSetJson } from "../change/changeset.js";
import { CHANGELOG_FILE, RELEASE_FILE, RELEASE_SCHEMA, formatRelease, parseChangelog, parseRelease, withEntry, type ReleaseEntry, type ReleaseState } from "./release.js";

export interface ReleaseWrite {
  state: ReleaseState;
  entry: ReleaseEntry;
  changed: boolean;
  path: string;
  /** One line for the terminal: "Wrote 2.0.0 to .lockstep/release.json" or "Already bumped to 2.0.0 for this spec pair". */
  note: string;
}

/** Equal when every field but the date is equal: a rerun on another day is still the same release. */
function sameEntry(a: ReleaseEntry, b: ReleaseEntry): boolean {
  const { date: _a, ...left } = a;
  const { date: _b, ...right } = b;
  return canonicalJson(left) === canonicalJson(right);
}

/**
 * The entry an earlier push of this change wrote: the newest entry, cut from the same base spec at another head.
 * Only the newest: an older entry with the same base was released before, and is history.
 */
export function supersededEntry(entries: readonly ReleaseEntry[], base: string, head: string): ReleaseEntry | undefined {
  const newest = entries[0];
  return newest?.head !== undefined && newest.base === base && newest.head !== head ? newest : undefined;
}

/** Pure: the next state. `dropped` is an earlier push's entry this one replaces or, with nothing to release, removes. */
export function nextRelease(state: ReleaseState, set: ChangeSet, notes: { changelog: string; migration?: string }, date: string): { state: ReleaseState; entry: ReleaseEntry; changed: boolean; dropped?: ReleaseEntry } {
  const existing = state.entries.find((entry) => entry.base === set.base.digest && entry.head === set.head.digest);
  const dropped = existing ? undefined : supersededEntry(state.entries, set.base.digest, set.head.digest);
  const level = set.kit.level === "none" ? undefined : set.kit.level;
  const packages = Object.fromEntries(Object.entries(set.decisions).map(([key, decision]) => [key, decision.level]));
  const entry: ReleaseEntry = {
    version: existing?.version ?? set.kit.to,
    date,
    ...(level ? { level } : {}),
    base: set.base.digest,
    head: set.head.digest,
    changeSet: contentDigest(changeSetJson(set)),
    ...(Object.keys(packages).length ? { packages } : {}),
    notes: notes.changelog,
    ...(notes.migration !== undefined && notes.migration.trim() !== "" ? { migration: notes.migration } : {}),
  };
  if (existing) {
    if (sameEntry(existing, entry)) return { state, entry: existing, changed: false };
    const replaced = { ...entry, version: existing.version };
    return { state: { ...state, entries: state.entries.map((candidate) => (candidate === existing ? replaced : candidate)) }, entry: replaced, changed: true };
  }
  if (dropped) {
    const rest = { ...state, entries: state.entries.filter((candidate) => candidate !== dropped) };
    if (!level) return { state: { ...rest, version: set.kit.from }, entry, changed: true, dropped };
    return { state: { ...withEntry(rest, entry), version: entry.version }, entry, changed: true, dropped };
  }
  if (!level) return { state, entry, changed: false };
  return { state: { ...withEntry(state, entry), version: entry.version }, entry, changed: true };
}

/** The state release.json holds, or, before it exists, the version the change set starts from and the sections of an existing CHANGELOG.md. */
function currentState(kitDir: string, set: ChangeSet): ReleaseState {
  const file = join(kitDir, RELEASE_FILE);
  if (existsSync(file)) return parseRelease(readFileSync(file, "utf8"));
  const changelog = join(kitDir, CHANGELOG_FILE);
  if (!existsSync(changelog)) return { schema: RELEASE_SCHEMA, version: set.kit.from, entries: [] };
  const { preamble, entries } = parseChangelog(readFileSync(changelog, "utf8"));
  return { schema: RELEASE_SCHEMA, version: set.kit.from, entries, preamble };
}

/** The only writer of .lockstep/release.json. Writes only when the state changes. */
export function applyRelease(kitDir: string, set: ChangeSet, notes: { changelog: string; migration?: string }, date: string): ReleaseWrite {
  const before = currentState(kitDir, set);
  const next = nextRelease(before, set, notes, date);
  const path = join(kitDir, RELEASE_FILE);
  if (next.changed) atomicWriteGenerated(kitDir, RELEASE_FILE, formatRelease(next.state));
  const note = next.changed
    ? next.dropped && set.kit.level === "none"
      ? `No release: nothing changed since the base spec; removed the unreleased ${next.dropped.version} entry an earlier push wrote to ${RELEASE_FILE}`
      : `Wrote ${next.entry.version} to ${RELEASE_FILE}${next.dropped ? ` (replaces the unreleased ${next.dropped.version} entry an earlier push of this change wrote)` : ""}`
    : set.kit.level === "none" && !before.entries.includes(next.entry)
      ? `No release: nothing changed, ${RELEASE_FILE} left as it is`
      : `Already bumped to ${next.entry.version} for this spec pair`;
  return { state: next.state, entry: next.entry, changed: next.changed, path, note };
}
