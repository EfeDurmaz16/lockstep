/**
 * generate's writer (design-pr8 2.9 and 3.10): the kit merged into the folder the user owns.
 *
 * Every file is rendered first (a generation that throws leaves the folder exactly as it was), then mergeKit
 * plans the folder against the old record and the seal, and only bytes that differ are written: the files,
 * the seal, the saved pristine copies and the two records. A regeneration with no input change and no new
 * edit writes nothing.
 *
 * `pristine` (generate --pristine) drops every sealed edit and custom delete. `dryRun` plans and writes nothing.
 */
import { existsSync, lstatSync, readdirSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ProjectConfig } from "../project.js";
import type { RuntimeContext } from "../runtime/context.js";
import { atomicWriteGenerated, ensureSafeDirectory } from "../safe-write.js";
import { type GeneratedKit, type RenderedKitFile, type WriteKitHooks } from "./generate.js";
import { ARTIFACT_MANIFEST_FILE, parseArtifactManifestJson, readArtifactManifest } from "./manifest.js";
import { gitMergeFile, mergeKit, type MergeOutcome, type MergePlan, type ThreeWay } from "./merge.js";
import { CUSTOM_FILE, formatSeal, isStatePath, ownershipOf, PRISTINE_DIR, readSeal } from "./ownership.js";
import { gitReaderFor } from "./pristine.js";
import { treeOfDir, treeOfFiles } from "./tree.js";

export interface ApplyResult {
  written: string[];
  removed: string[];
  /** Paths whose hand edit was kept (sealed as it is, or merged). */
  kept: string[];
  conflicts: MergeOutcome[];
  outcomes: MergeOutcome[];
}

export interface ApplyOptions {
  pristine?: boolean;
  dryRun?: boolean;
  /** The project the generation used: its `ownership.user` globs. */
  project?: ProjectConfig;
  /** Test seam: the three-way merge. Default git merge-file through runtime.spawn. */
  merge?: ThreeWay;
  /** generate starts its kit gates as each emitter group renders, before anything is written (see WriteKitHooks). */
  hooks?: WriteKitHooks;
}

/** Whether `rel` names an entry of any kind (a file, a link, a folder) inside `outDir`. */
function presentWithin(outDir: string, rel: string): boolean {
  try {
    lstatSync(join(outDir, rel));
    return true;
  } catch {
    return false;
  }
}

function byPath(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Remove a regular file below outDir, then each folder above it that the removal left empty. */
function removeWithin(outDir: string, rel: string): void {
  const root = resolve(outDir);
  const target = join(root, rel);
  try {
    if (!lstatSync(target).isFile()) return;
  } catch {
    return;
  }
  unlinkSync(target);
  let dir = dirname(target);
  while (dir !== root && dir.startsWith(`${root}/`)) {
    try {
      if (readdirSync(dir).length) return;
      rmdirSync(dir);
    } catch {
      return;
    }
    dir = dirname(dir);
  }
}

/** Every path a plan writes or removes, kit paths and state paths together. */
export function planPaths(plan: MergePlan, sealText: string | undefined, sealOnDisk: string | undefined): { write: Record<string, string>; remove: string[] } {
  const write: Record<string, string> = { ...plan.write };
  const remove = [...plan.remove];
  for (const [path, text] of Object.entries(plan.pristine.write)) write[`${PRISTINE_DIR}/${path}`] = text;
  for (const path of plan.pristine.remove) remove.push(`${PRISTINE_DIR}/${path}`);
  if (sealText === undefined) {
    if (sealOnDisk !== undefined) remove.push(CUSTOM_FILE);
  } else if (sealText !== sealOnDisk) write[CUSTOM_FILE] = sealText;
  return { write, remove: remove.sort(byPath) };
}

/** generate's writer. Writes nothing when the plan is empty. `pristine: true` drops every sealed edit (generate --pristine). */
export async function applyKit(kit: GeneratedKit, outDir: string, runtime: RuntimeContext, options: ApplyOptions = {}): Promise<ApplyResult> {
  const files: Record<string, string> = {};
  const rendered = new Map<string, RenderedKitFile>();
  const afterGroup = options.hooks?.afterGroup;
  const userOwned: string[] = [];
  for (const file of kit.files(afterGroup ? (group) => afterGroup(group, rendered) : undefined)) {
    files[file.path] = file.text();
    if (file.ownership === "user") userOwned.push(file.path);
    if (afterGroup) rendered.set(file.path, { text: files[file.path]!, userOwned: file.ownership === "user" });
  }
  // A file of ownership "user" (a hooks stub, design-pr6) is written only when absent: the record does not list it,
  // so once it exists it is the user's, never merged, replaced or removed (textAfterWrite reads it the same way).
  for (const path of userOwned) if (presentWithin(outDir, path)) delete files[path];
  const recordText = files[ARTIFACT_MANIFEST_FILE];
  if (recordText === undefined) throw new Error(`applyKit: the kit has no ${ARTIFACT_MANIFEST_FILE}`);
  const manifest = parseArtifactManifestJson(JSON.parse(recordText)).manifest;
  if (!options.dryRun) ensureSafeDirectory(outDir);
  const tree = existsSync(outDir) ? treeOfDir(outDir) : treeOfFiles({});
  const read = readArtifactManifest(tree);
  const previous = read.ok ? read.manifest : undefined;
  const seal = readSeal(tree);
  const ownership = ownershipOf(tree, Object.keys(files), previous, options.project);
  let scratch: string | undefined;
  const merge: ThreeWay = options.merge ?? ((mine, base, theirs, labels) => {
    scratch ??= runtime.workspace.scratch("kit-merge");
    return gitMergeFile(runtime, scratch)(mine, base, theirs, labels);
  });
  const git = gitReaderFor(outDir, runtime);
  let plan: MergePlan;
  try {
    plan = await mergeKit(tree, { files, manifest }, previous, ownership, seal, { merge, ...(git ? { git } : {}), ...(options.pristine ? { pristine: true } : {}) });
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  const sealText = Object.keys(plan.seal.files).length ? formatSeal(plan.seal) : undefined;
  const { write, remove } = planPaths(plan, sealText, tree.read(CUSTOM_FILE));
  if (!options.dryRun) {
    for (const path of Object.keys(write).sort(byPath)) atomicWriteGenerated(outDir, path, write[path]!);
    for (const path of remove) removeWithin(outDir, path);
  }
  return {
    written: Object.keys(write).sort(byPath),
    removed: remove,
    kept: plan.outcomes.filter((row) => row.result === "kept-custom" || row.result === "merged").map((row) => row.path),
    conflicts: plan.conflicts,
    outcomes: plan.outcomes,
  };
}

/** "kept 2 custom edits (README.md, src/acme/client.py), 1 custom delete, 0 conflicts", or undefined when there is nothing custom. */
export function customSummary(result: ApplyResult): string | undefined {
  const deletes = result.outcomes.filter((row) => row.result === "kept-deleted").map((row) => row.path);
  if (!result.kept.length && !deletes.length && !result.conflicts.length) return undefined;
  const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;
  const kept = `kept ${plural(result.kept.length, "custom edit")}${result.kept.length ? ` (${result.kept.join(", ")})` : ""}`;
  return `${kept}, ${plural(deletes.length, "custom delete")}, ${plural(result.conflicts.length, "conflict")}`;
}

/**
 * The lines every kit writer prints after applyKit: what was written, the retired files removed, the kept
 * hand edits, and one line per conflict. generate, polish, upgrade and `lockstep <spec>` all print these, so
 * a sealed edit is never kept by one writer and silently dropped by another.
 */
export function applyLines(result: ApplyResult, outDir: string): string[] {
  const kitPaths = result.outcomes.filter((row) => row.result !== "removed" && row.result !== "kept-orphan").length;
  const writes = new Set(result.written);
  const changed = result.outcomes.filter((row) => writes.has(row.path)).length;
  const lines = [`wrote ${kitPaths} files to ${outDir}${kitPaths - changed ? ` (${kitPaths - changed} unchanged)` : ""}`];
  const retired = result.removed.filter((path) => !isStatePath(path));
  if (retired.length) lines.push(`removed ${retired.length} file${retired.length === 1 ? "" : "s"} the generator no longer writes: ${retired.join(", ")}`);
  const summary = customSummary(result);
  if (summary) lines.push(summary);
  lines.push(...conflictLines(result));
  return lines;
}

/** One line per conflict: the path and what to do. */
export function conflictLines(result: ApplyResult): string[] {
  return result.conflicts.map((row) => {
    const what = row.result === "path-taken"
      ? row.note ?? "the generator now writes this path"
      : row.note ?? `${row.markers ?? 1} conflict${(row.markers ?? 1) === 1 ? "" : "s"} marked in the file; resolve them, then run lockstep generate`;
    return `conflict ${row.path}: ${what}`;
  });
}
