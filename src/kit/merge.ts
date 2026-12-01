/**
 * Custom code that survives regeneration (design-pr8 2.9 and 3.10): the plan generate writes.
 *
 * Every path the new kit writes, the old record lists, or the seal names is decided once. A file nobody edited
 * takes the new bytes. A file the user edited keeps the edit: when the generator writes the same bytes as
 * before the edit is sealed as it is, otherwise the edit is merged three ways onto the new bytes over the
 * pristine base (kit/pristine.ts) and sealed when the merge is clean. A file the user deleted stays deleted.
 * A file the generator no longer writes is removed only when nobody edited it.
 *
 * mergeKit is pure given its inputs: it reads the tree and calls the merge and the git reader it is handed;
 * it writes nothing. The plan holds only bytes that differ from the tree, so a second plan over the tree the
 * first one wrote is empty (the property the tests hold it to).
 *
 * A conflict stays a conflict until the user resolves it: the merge's markers are in the file, or, when no
 * base could be found, the new bytes wait beside the file as `<path>.lockstep-new`. Both are seen on the next
 * run, so a second generate never seals an unresolved conflict.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeContext } from "../runtime/context.js";
import { PROJECT_FILE } from "./inputs.js";
import { ARTIFACT_MANIFEST_FILE, RELEASE_MANIFEST_FILE, sha256Hex as sha256, type ArtifactManifestV2 } from "./manifest.js";
import { classify, emptySeal, hasConflictMarkers, INPUT_FILES, NEW_SUFFIX, PRISTINE_DIR, type CustomSeal, type Ownership } from "./ownership.js";
import { baseOf, type BaseSource, type GitReader } from "./pristine.js";
import type { KitTree } from "./tree.js";

export type MergeResult = "written" | "unchanged" | "kept-custom" | "merged" | "conflict" | "kept-deleted" | "removed" | "kept-orphan" | "path-taken" | "ignored";

export interface MergeOutcome {
  path: string;
  result: MergeResult;
  base: BaseSource;
  markers?: number;
  note?: string;
}

export interface MergePlan {
  /** Bytes to write. Only paths whose bytes differ from the tree. */
  write: Record<string, string>;
  remove: string[];
  seal: CustomSeal;
  /** Saved pristine copies to write or remove under PRISTINE_DIR. Keys are kit paths, not pristine paths. */
  pristine: { write: Record<string, string>; remove: string[] };
  outcomes: MergeOutcome[];
  conflicts: MergeOutcome[];
}

export interface MergeText {
  text: string;
  conflicts: number;
}

/** A three-way text merge. Async: git runs through runtime.spawn. */
export interface ThreeWay {
  (mine: string, base: string, theirs: string, labels: { mine: string; base: string; theirs: string }): Promise<MergeText>;
}

export interface MergeDeps {
  merge: ThreeWay;
  git?: GitReader;
  /** generate --pristine: every sealed edit and every custom delete is dropped; the user's own files stay. */
  pristine?: boolean;
}

/** Files Lockstep rewrites every run and never merges: the records of the generation itself. */
const RECORDS: ReadonlySet<string> = new Set([ARTIFACT_MANIFEST_FILE, RELEASE_MANIFEST_FILE]);
const GIT_MERGE_TIMEOUT_MS = 60_000;

let mergeCounter = 0;

/** `git merge-file -p --diff3` through runtime.spawn on three scratch files. */
export function gitMergeFile(runtime: RuntimeContext, scratch: string): ThreeWay {
  return async (mine, base, theirs, labels) => {
    const git = runtime.spawn.which("git");
    if (!git) throw new Error("git is not on PATH: the three-way merge of a hand edit needs git merge-file");
    mergeCounter += 1;
    const stem = join(scratch, `m${process.pid}-${mergeCounter}`);
    const files = { mine: `${stem}.mine`, base: `${stem}.base`, theirs: `${stem}.theirs` };
    writeFileSync(files.mine, mine);
    writeFileSync(files.base, base);
    writeFileSync(files.theirs, theirs);
    const result = await runtime.spawn.run(git, ["merge-file", "-p", "--diff3", "-L", labels.mine, "-L", labels.base, "-L", labels.theirs, files.mine, files.base, files.theirs], {
      cwd: scratch,
      timeoutMs: GIT_MERGE_TIMEOUT_MS,
      outputCapBytes: 64 * 1024 * 1024,
    });
    // git merge-file exits with the number of conflicts (capped at 127), or a negative number on error.
    if (result.exit === null || result.exit > 127 || result.timedOut || result.outputCapped) {
      throw new Error(`git merge-file failed (exit ${result.exit ?? result.signal}): ${result.stderr.trim()}`);
    }
    const text = Buffer.from(result.stdoutBytes).toString("utf8");
    const markers = text.split("\n").filter((line) => /^<{7}( |$)/.test(line)).length;
    return { text, conflicts: Math.max(result.exit, markers) };
  };
}

function byPath(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The new kit's pristine hash of a path: the record's row when it has one, else the bytes' own. */
function hashesOf(kit: { files: Readonly<Record<string, string>>; manifest: ArtifactManifestV2 }): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of kit.manifest.files) out.set(row.path, row.sha256);
  for (const [path, text] of Object.entries(kit.files)) if (!out.has(path)) out.set(path, sha256(text));
  return out;
}

/** Pure given its inputs. `tree` is the user's tree; `kit` is the new pristine kit. */
export async function mergeKit(
  tree: KitTree,
  kit: { files: Readonly<Record<string, string>>; manifest: ArtifactManifestV2 },
  previous: ArtifactManifestV2 | undefined,
  ownership: Ownership,
  seal: CustomSeal,
  deps: MergeDeps,
): Promise<MergePlan> {
  const write: Record<string, string> = {};
  const remove = new Set<string>();
  const nextSeal = emptySeal();
  const keepPristine = new Map<string, string>();
  const outcomes: MergeOutcome[] = [];
  const newHash = hashesOf(kit);
  const oldHash = new Map((previous?.files ?? []).map((row) => [row.path, row.sha256] as const));
  const sealed = deps.pristine ? {} : seal.files;

  const put = (path: string, text: string): void => {
    if (tree.read(path) !== text) write[path] = text;
  };
  const outcome = (path: string, result: MergeResult, base: BaseSource = "none", extra: Partial<MergeOutcome> = {}): void => {
    outcomes.push({ path, result, base, ...extra });
  };
  /** The new bytes wait beside a file whose conflict has no markers (no base, or a path the user took). */
  const sideBySide = (path: string, text: string): void => put(`${path}${NEW_SUFFIX}`, text);
  const dropSide = (path: string): void => {
    if (tree.read(`${path}${NEW_SUFFIX}`) !== undefined) remove.add(`${path}${NEW_SUFFIX}`);
  };
  const sealEdit = (path: string, base: string, mine: string, pristine: string): void => {
    nextSeal.files[path] = { kind: "edit", base, mine: sha256(mine) };
    keepPristine.set(path, pristine);
  };

  const paths = new Set<string>([...Object.keys(kit.files), ...oldHash.keys(), ...Object.keys(sealed)]);
  for (const path of [...paths].sort(byPath)) {
    const theirs = kit.files[path];
    const mine = tree.read(path);
    if (RECORDS.has(path)) {
      if (theirs === undefined) continue;
      if (mine === theirs) outcome(path, "unchanged");
      else {
        put(path, theirs);
        outcome(path, "written");
      }
      continue;
    }
    const cls = classify(path, ownership);
    if (cls !== "generated") {
      // The user's by .lockstepignore or ownership.user: never written, never removed.
      outcome(path, "ignored", "none", { note: cls === "ignored" ? ".lockstepignore" : cls === "state" ? "Lockstep state" : "ownership.user" });
      continue;
    }
    const recorded = oldHash.get(path);
    const entry = sealed[path];
    const side = tree.read(`${path}${NEW_SUFFIX}`);

    if (theirs !== undefined) {
      const theirsHash = newHash.get(path)!;
      if (mine === undefined) {
        if (!deps.pristine && !INPUT_FILES.has(path) && (recorded !== undefined || entry?.kind === "delete")) {
          nextSeal.files[path] = { kind: "delete", base: theirsHash };
          outcome(path, "kept-deleted");
        } else {
          put(path, theirs);
          outcome(path, "written");
        }
        dropSide(path);
        continue;
      }
      if (path === PROJECT_FILE) {
        // The kit's lockstep.yaml is the user's file once it exists: generation reads it and never writes over it.
        outcome(path, mine === theirs ? "unchanged" : "ignored", "none", mine === theirs ? {} : { note: "your project file" });
        continue;
      }
      if (mine === theirs) {
        outcome(path, "unchanged");
        dropSide(path);
        continue;
      }
      const mineHash = sha256(mine);
      if (INPUT_FILES.has(path) || (recorded !== undefined && mineHash === recorded)) {
        put(path, theirs);
        outcome(path, "written", "committed", INPUT_FILES.has(path) && mineHash !== recorded ? { note: "an input file: generation read it and writes what it derives" } : {});
        dropSide(path);
        continue;
      }
      if (recorded === undefined) {
        // The user owns a file where a new generated file wants to be.
        sideBySide(path, theirs);
        keepPristine.set(path, theirs);
        outcome(path, "path-taken", "none", { note: `the generator now writes this path; its bytes are in ${path}${NEW_SUFFIX}` });
        continue;
      }
      if (deps.pristine) {
        put(path, theirs);
        outcome(path, "written", "none", { note: "--pristine dropped the hand edit" });
        dropSide(path);
        continue;
      }
      if (side !== undefined) {
        // A conflict with no markers waits for the user: merge by hand, delete the side file, run generate.
        sideBySide(path, theirs);
        keepPristine.set(path, theirs);
        outcome(path, "conflict", "none", { note: `unresolved: compare with ${path}${NEW_SUFFIX}, merge by hand, delete it, then run generate` });
        continue;
      }
      if (hasConflictMarkers(mine)) {
        keepPristine.set(path, theirs);
        outcome(path, "conflict", "none", { note: "unresolved: the file still holds conflict markers", markers: mine.split("\n").filter((line) => /^<{7}( |$)/.test(line)).length });
        continue;
      }
      if (theirsHash === recorded) {
        sealEdit(path, theirsHash, mine, theirs);
        outcome(path, "kept-custom", "unchanged-output");
        continue;
      }
      const base = await baseOf(path, recorded, { tree, newPristine: theirs, ...(deps.git ? { git: deps.git } : {}) });
      if (base.text === undefined) {
        sideBySide(path, theirs);
        keepPristine.set(path, theirs);
        outcome(path, "conflict", "none", { note: `no base: the bytes your edit sits on are gone; the new bytes are in ${path}${NEW_SUFFIX}` });
        continue;
      }
      let merged;
      try {
        merged = await deps.merge(mine, base.text, theirs, { mine: `${path} (yours)`, base: `${path} (generated before)`, theirs: `${path} (generated now)` });
      } catch (error) {
        sideBySide(path, theirs);
        keepPristine.set(path, theirs);
        outcome(path, "conflict", base.source, { note: `merge failed (${error instanceof Error ? error.message : String(error)}); the new bytes are in ${path}${NEW_SUFFIX}` });
        continue;
      }
      if (merged.conflicts === 0) {
        put(path, merged.text);
        if (merged.text === theirs) outcome(path, "written", base.source, { note: "the hand edit is already in the new bytes" });
        else {
          sealEdit(path, theirsHash, merged.text, theirs);
          outcome(path, "merged", base.source);
        }
      } else {
        put(path, merged.text);
        keepPristine.set(path, theirs);
        outcome(path, "conflict", base.source, { markers: merged.conflicts });
      }
      continue;
    }

    // The new kit does not write this path.
    if (recorded === undefined || mine === undefined) continue;
    if (sha256(mine) === recorded) {
      remove.add(path);
      outcome(path, "removed", "committed");
    } else {
      outcome(path, "kept-orphan", "none", { note: "the generator no longer writes this file; it is yours now" });
    }
    dropSide(path);
  }

  // Saved pristine copies: one per sealed edit or open conflict, written only when the bytes differ.
  const pristineWrite: Record<string, string> = {};
  const pristineRemove: string[] = [];
  for (const [path, text] of keepPristine) if (tree.read(`${PRISTINE_DIR}/${path}`) !== text) pristineWrite[path] = text;
  for (const stored of tree.list(`${PRISTINE_DIR}/`)) {
    const path = stored.slice(PRISTINE_DIR.length + 1);
    if (!keepPristine.has(path)) pristineRemove.push(path);
  }

  const conflicts = outcomes.filter((row) => row.result === "conflict" || row.result === "path-taken");
  return {
    write,
    remove: [...remove].sort(byPath),
    seal: nextSeal,
    pristine: { write: pristineWrite, remove: pristineRemove.sort(byPath) },
    outcomes,
    conflicts,
  };
}
