/**
 * The release train (design-pr8 2.10, 3.12): one rolling pull request per generated target, one issue per
 * hand-written target, each updated in place, from one ChangeSet.
 *
 * planTarget reads and never writes. For a generated target it lists the repository tree once, compares each
 * file's git blob sha with the blob the target's artifact-manifest.json recorded (an unedited file's bytes are
 * never read), regenerates the kit at the target's next version, and plans the branch's changes: the kit files
 * through mergeKit (sealed hand edits kept, conflicts listed) for a generated-with-custom target, as the kit has
 * them for a generated one (edits are listed as overwritten), plus the seal, the pristine copies and
 * .lockstep/release.json. A plan whose digest equals the marker on the open pull request sends no write.
 *
 * applyTarget sends the plan: one commit, the branch moved, the pull request opened or edited (rolling-pr.ts).
 */
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { maxLevel, type ChangeSet, type Level, type ReleasePolicy, type SemverDecision } from "../change/model.js";
import { nextVersion, shiftedLevel } from "../change/decide.js";
import { renderNotes } from "../change/render/changelog.js";
import { GitHubApiError, parseRepo, repoName, type GitHubClient, type RepoRef } from "../github/client.js";
import { oneLine } from "../github/sanitize.js";
import { fitBody } from "../github/upsert.js";
import { graphOfView, legacyApi } from "../graph/legacy.js";
import { isGraphqlSource } from "../graphql.js";
import { planPaths } from "../kit/apply.js";
import { generateKit, kitFiles } from "../kit/generate.js";
import { inputsOf, PROJECT_FILE, projectLoadOptions, type KitSources } from "../kit/inputs.js";
import { ARTIFACT_MANIFEST_FILE, parseArtifactManifestJson, RELEASE_MANIFEST_FILE, sha256Hex, type ArtifactManifestV2 } from "../kit/manifest.js";
import { gitMergeFile, mergeKit, type MergeOutcome, type ThreeWay } from "../kit/merge.js";
import { classify, CUSTOM_FILE, emptySeal, formatSeal, IGNORE_FILE, INPUT_FILES, isStatePath, NEW_SUFFIX, ownershipOf, readSeal } from "../kit/ownership.js";
import { CHANGELOG_FILE, formatRelease, RELEASE_FILE } from "../kit/release.js";
import { nextRelease } from "../kit/release-write.js";
import type { KitTree } from "../kit/tree.js";
import { LOCKFILE_NAME } from "../lock/v2.js";
import type { ApiGraph } from "../graph/types.js";
import type { ProjectConfig } from "../project.js";
import type { RuntimeContext } from "../runtime/context.js";
import { applyHandwritten, handwrittenPlan, type FailingTestExporter, type IssueInputPlan } from "./handwritten.js";
import { includes, repoPathOf, type TrainManifest, type TrainTarget } from "./manifest.js";
import {
  askToMergeBase,
  assertBranchAllowed,
  branchState,
  closedWithDigest,
  defaultBranch,
  gitBlobOf,
  markerDigest,
  pushCommit,
  snapshotAt,
  TRAILER,
  trainMarker,
  upsertPull,
  type BranchState,
  type RepoSnapshot,
  type TreeChange,
} from "./rolling-pr.js";

export type TrainAction =
  | { kind: "open-pr" | "update-pr"; branch: string; files: number; conflicts: number }
  | { kind: "open-issue" | "update-issue" }
  | { kind: "none"; why: "up-to-date" | "no-change-for-target" }
  | { kind: "blocked"; why: "human-commits-and-base-moved" | "branch-not-allowed" | "workflow-path" | "no-record" | "unreadable" | "pull-closed"; detail: string };

export interface TargetPlan {
  target: TrainTarget;
  decision?: SemverDecision;
  /** The level the target's version moves by, and its versions. */
  level?: Level;
  version?: { from: string; to: string };
  action: TrainAction;
  /** Git tree changes for the branch, as repository paths. Never a path under .github/workflows. */
  changes: TreeChange[];
  merges: MergeOutcome[];
  /** Generated targets only: hand edits the branch overwrites. */
  overwritten: string[];
  title: string;
  body: string;
  /** sha256 of the plan content. A run whose digest equals the marker on the open PR or issue sends no write. */
  digest: string;
  /** Write requests this target sent (or, on a dry run, planned). Set by applyTarget. */
  writes: number;
  branch?: string;
  base?: string;
  pull?: { number: number; url?: string };
  issue?: { number?: number; url?: string; action: string };
  /** Lines for the terminal beyond the action. */
  notes: string[];
  /** Internal: the issue a hand-written target sends. */
  issueInput?: IssueInputPlan;
  /** Internal: what applyTarget needs. */
  push?: { parent: string; parentTree: string; expectedTip: string | undefined; message: string; state: BranchState };
}

export interface TrainContext {
  runtime: RuntimeContext;
  client: GitHubClient;
  set: ChangeSet;
  policy: ReleasePolicy;
  /** The head spec the targets are regenerated from. */
  spec: { input: string; text: string };
  project?: ProjectConfig;
  cwd: string;
  manifest: TrainManifest;
  write: boolean;
  today: string;
  /** Kit files by generation key: targets whose sources and version agree share one generation. */
  kits?: Map<string, { files: Record<string, string>; name: string }>;
  /** Recreate a branch a human pushed to when the base moved, instead of blocking. */
  forceBranch?: boolean;
  /** PR 5's failing-test exporter, when one is registered. Absent: hand-written targets get an issue only. */
  exporter?: FailingTestExporter;
  specUrl?: string;
  /** Test seam: the three-way merge. Default git merge-file through runtime.spawn. */
  merge?: ThreeWay;
  /** The head spec's graph: the reference a hand-written SDK's requests are joined to. */
  headGraph?: ApiGraph;
}

const WORKFLOWS = ".github/workflows/";

function byPath(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function emptyPlan(target: TrainTarget, action: TrainAction, extra: Partial<TargetPlan> = {}): TargetPlan {
  return { target, action, changes: [], merges: [], overwritten: [], title: "", body: "", digest: "", writes: 0, notes: [], ...extra };
}

/* ------------------------------------------------------------------------
 * Levels and versions.
 * --------------------------------------------------------------------- */

const SDK_TARGET: Readonly<Record<string, string>> = { ts: "ts", js: "ts", python: "python", go: "go" };

/** The package decision that is the target's: its language's SDK, or its CLI or MCP package. Undefined for docs and a whole-kit target. */
export function decisionOf(target: TrainTarget, set: ChangeSet): SemverDecision | undefined {
  const want = target.kind === "sdk" ? (target.language ? SDK_TARGET[target.language] : undefined) : target.kind === "docs" ? undefined : target.kind;
  if (!want) return undefined;
  return Object.values(set.decisions).find((decision) => decision.package.target === want);
}

/** The level the target's version moves by, before the pre-1.0 shift: the kit's for policy "kit", else its own package's. */
export function requiredOf(target: TrainTarget, set: ChangeSet): Level {
  if (target.versionPolicy === "kit") return set.kit.required;
  const decision = decisionOf(target, set);
  if (decision) return decision.required;
  // A whole-kit or docs target follows the highest package level.
  return Object.values(set.decisions).reduce<Level>((level, row) => maxLevel(level, row.required), "none");
}

/* ------------------------------------------------------------------------
 * The target's kit, read from its tree.
 * --------------------------------------------------------------------- */

interface TargetTree {
  /** Kit path -> git blob sha. */
  blobs: Map<string, string>;
  read(kitPath: string): Promise<string | undefined>;
}

function targetTree(target: TrainTarget, snapshot: RepoSnapshot): TargetTree {
  const prefix = target.path ? `${target.path}/` : "";
  const blobs = new Map<string, string>();
  for (const [path, sha] of snapshot.blobs) if (path.startsWith(prefix)) blobs.set(path.slice(prefix.length), sha);
  return { blobs, read: (kitPath) => snapshot.read(repoPathOf(target, kitPath)) };
}

/**
 * The kit files generation reads from a kit folder, read from a repository instead (`read` takes a kit path): the
 * lock, the release state (else the changelog), the action pin's workflow, the kit's own lockstep.yaml and its
 * stored spec copy. Moved from the old github/kit.ts readRepoKit.
 */
export async function repoSources(read: (kitPath: string) => Promise<string | undefined>): Promise<{ sources: KitSources; stored?: string }> {
  const [lock, release, workflow, projectFile, openapi, graphql] = await Promise.all([
    read(LOCKFILE_NAME),
    read(RELEASE_FILE),
    read("ci/lockstep.yml"),
    read(PROJECT_FILE),
    read("openapi.yaml"),
    read("schema.graphql"),
  ]);
  const changelog = release === undefined ? await read(CHANGELOG_FILE) : undefined;
  const stored = openapi !== undefined ? { path: "openapi.yaml", text: openapi } : graphql !== undefined ? { path: "schema.graphql", text: graphql } : undefined;
  return {
    sources: {
      ...(lock !== undefined ? { lock } : {}),
      ...(release !== undefined ? { release } : {}),
      ...(changelog !== undefined ? { changelog } : {}),
      ...(workflow !== undefined ? { workflow } : {}),
      ...(projectFile !== undefined ? { projectFile } : {}),
      ...(stored ? { storedSpec: () => stored } : {}),
    },
    ...(stored ? { stored: stored.text } : {}),
  };
}

/** The generation inputs of a target's kit: inputsOf (the rules resolveInputs applies to a folder) over its repository's files. */
export function targetInputs(sources: KitSources, options: { cwd: string; project?: ProjectConfig; spec: { input: string; text: string } }): ReturnType<typeof inputsOf> {
  return inputsOf(sources, { cwd: options.cwd, invoked: options.cwd, project: options.project ?? null, specOverride: options.spec.input, specText: options.spec.text });
}

function plainSources(sources: KitSources): Record<string, string | undefined> {
  return { lock: sources.lock, release: sources.release, changelog: sources.changelog, workflow: sources.workflow, projectFile: sources.projectFile };
}

/** The kit the head spec generates for these sources, cached by everything that feeds it. */
function generateFor(context: TrainContext, sources: KitSources): { files: Record<string, string>; name: string } {
  const key = sha256Hex(JSON.stringify([context.spec.input, sha256Hex(context.spec.text), plainSources(sources), sources.storedSpec?.()?.text ? sha256Hex(sources.storedSpec()!.text) : null]));
  const cached = context.kits?.get(key);
  if (cached) return cached;
  const inputs = targetInputs(sources, context);
  const project = inputs.project;
  const view = isGraphqlSource(context.spec.input)
    ? legacyApi(context.spec.input, { text: context.spec.text, ...(project?.name ? { graphqlName: project.name } : {}) })
    : legacyApi(context.spec.input, { text: context.spec.text, ...projectLoadOptions(project) });
  const kit = generateKit(graphOfView(view), inputs, { view });
  const result = { files: kitFiles(kit), name: view.name };
  context.kits?.set(key, result);
  return result;
}

/** The release state the target holds now (release.json, else what generation reads from its legacy sources). */
function currentRelease(context: TrainContext, sources: KitSources, stored: string | undefined) {
  return targetInputs(sources, { ...context, spec: { input: context.spec.input, text: stored ?? context.spec.text } }).release;
}

/* ------------------------------------------------------------------------
 * The plan of a generated target.
 * --------------------------------------------------------------------- */

const RECORDS: ReadonlySet<string> = new Set([ARTIFACT_MANIFEST_FILE, RELEASE_MANIFEST_FILE]);

/** A KitTree over prefetched bytes; `list` sees every path of the tree. */
function prefetchedTree(paths: readonly string[], bytes: ReadonlyMap<string, string>): KitTree {
  const sorted = [...paths].sort(byPath);
  return {
    read: (path) => bytes.get(path),
    list: (prefix = "") => sorted.filter((path) => path.startsWith(prefix)),
  };
}

interface KitPlan {
  /** Kit-relative writes and removes. */
  write: Record<string, string>;
  remove: string[];
  merges: MergeOutcome[];
  overwritten: string[];
}

async function planKit(target: TrainTarget, context: TrainContext, tree: TargetTree, headFiles: Record<string, string>, previous: ArtifactManifestV2): Promise<KitPlan> {
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(headFiles)) if (includes(target, path) || RECORDS.has(path)) files[path] = text;
  const recordBlob = new Map(previous.files.map((row) => [row.path, row.gitBlob] as const));
  const treePaths = [...tree.blobs.keys()];
  const edited = (path: string): boolean => {
    const sha = tree.blobs.get(path);
    const recorded = recordBlob.get(path);
    return sha !== undefined && recorded !== undefined && (recorded === "" || recorded !== sha);
  };
  // Bytes the merge may read: the state files, the ignore file, and every path that is not trivially decided.
  const custom = target.ownership === "generated-with-custom";
  const stateRead = treePaths.filter((path) => isStatePath(path) || path === IGNORE_FILE);
  const fetched = new Map<string, string>();
  const prefetch = async (paths: Iterable<string>): Promise<void> => {
    await Promise.all([...paths].filter((path) => tree.blobs.has(path) && !fetched.has(path)).map(async (path) => {
      const text = await tree.read(path);
      if (text !== undefined) fetched.set(path, text);
    }));
  };
  await prefetch(stateRead);
  const view = prefetchedTree(treePaths, fetched);
  const ownership = ownershipOf(view, Object.keys(files), previous, context.project);
  const seal = custom ? readSeal(view) : emptySeal();

  const write: Record<string, string> = {};
  const remove: string[] = [];
  const overwritten: string[] = [];
  const interesting = new Set<string>();
  const paths = new Set<string>([...Object.keys(files), ...recordBlob.keys()]);
  for (const path of [...paths].sort(byPath)) {
    const theirs = files[path];
    const sha = tree.blobs.get(path);
    if (theirs !== undefined && (RECORDS.has(path) || INPUT_FILES.has(path))) {
      // The records and the generation inputs are always the new bytes.
      if (sha !== gitBlobOf(theirs)) write[path] = theirs;
      continue;
    }
    if (classify(path, ownership) !== "generated") continue;
    if (!includes(target, path)) continue;
    // The kit's lockstep.yaml is the user's file once it exists: generation reads it and never writes over it.
    if (path === PROJECT_FILE && sha !== undefined) continue;
    if (!custom) {
      if (theirs !== undefined) {
        if (sha !== gitBlobOf(theirs)) write[path] = theirs;
        if (edited(path)) overwritten.push(path);
      } else if (sha !== undefined && recordBlob.has(path)) {
        remove.push(path);
        if (edited(path)) overwritten.push(path);
      }
      continue;
    }
    const recorded = recordBlob.has(path);
    if (seal.files[path] || edited(path) || (recorded && sha === undefined) || (!recorded && sha !== undefined) || tree.blobs.has(`${path}${NEW_SUFFIX}`)) interesting.add(path);
    else if (theirs !== undefined) {
      if (sha !== gitBlobOf(theirs)) write[path] = theirs;
    } else if (sha !== undefined) remove.push(path);
  }
  for (const path of Object.keys(seal.files)) if (classify(path, ownership) === "generated") interesting.add(path);
  if (!custom) return { write, remove: remove.sort(byPath), merges: [], overwritten: overwritten.sort(byPath) };

  await prefetch(interesting);
  const subKit: Record<string, string> = {};
  for (const path of interesting) if (files[path] !== undefined) subKit[path] = files[path]!;
  const headRecord = parseArtifactManifestJson(JSON.parse(headFiles[ARTIFACT_MANIFEST_FILE] ?? "{}")).manifest;
  const subPrevious: ArtifactManifestV2 = { ...previous, files: previous.files.filter((row) => interesting.has(row.path)) };
  let scratch: string | undefined;
  const merge: ThreeWay = context.merge ?? ((mine, base, theirs, labels) => {
    scratch ??= context.runtime.workspace.scratch("train-merge");
    return gitMergeFile(context.runtime, scratch)(mine, base, theirs, labels);
  });
  let plan;
  try {
    plan = await mergeKit(view, { files: subKit, manifest: headRecord }, subPrevious, ownership, seal, { merge });
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  const sealText = Object.keys(plan.seal.files).length ? formatSeal(plan.seal) : undefined;
  const merged = planPaths(plan, sealText, view.read(CUSTOM_FILE));
  for (const [path, text] of Object.entries(merged.write)) write[path] = text;
  for (const path of merged.remove) if (!remove.includes(path)) remove.push(path);
  return { write, remove: remove.sort(byPath), merges: plan.outcomes, overwritten: [] };
}

/* ------------------------------------------------------------------------
 * Body, title, digest.
 * --------------------------------------------------------------------- */

/** A Conventional Commits title. "!" marks a break by the required level, even when the pre-1.0 shift makes it a minor. */
function titleOf(name: string, level: Level, required: Level, version: { from: string; to: string }): string {
  const subject = `sync with the ${oneLine(name)} API spec`;
  const suffix = version.to !== version.from ? ` (${version.from} to ${version.to})` : "";
  if (required === "major") return `feat(sdk)!: ${subject}${suffix}`;
  if (level === "minor") return `feat(sdk): ${subject}${suffix}`;
  if (level === "patch") return `fix(sdk): ${subject}${suffix}`;
  return `chore(sdk): ${subject}${suffix}`;
}

function bodyOf(target: TrainTarget, context: TrainContext, input: { name: string; level: Level; version: { from: string; to: string }; changes: TreeChange[]; merges: MergeOutcome[]; overwritten: string[]; decision?: SemverDecision }): string {
  const lines: string[] = [];
  lines.push(`Lockstep regenerated this ${target.kind === "sdk" ? "SDK" : target.kind} from the ${oneLine(input.name)} API spec. It updates this pull request in place when the spec changes again.`, "");
  if (context.specUrl) lines.push(`Spec change: ${context.specUrl}`, "");
  const policy = target.versionPolicy === "kit" ? "the kit's version" : "this target's own version";
  lines.push(input.version.to !== input.version.from
    ? `**Version: ${input.version.from} to ${input.version.to}** (${input.level}, ${policy}).`
    : `**Version stays ${input.version.from}.**`, "");
  if (input.decision?.unproven) lines.push(`The level rests on the wire change alone: ${input.decision.unproven}.`, "");
  lines.push("### What changed", "", renderNotes(context.set).trim(), "");
  const conflicts = input.merges.filter((row) => row.result === "conflict" || row.result === "path-taken");
  const kept = input.merges.filter((row) => row.result === "kept-custom" || row.result === "merged");
  if (conflicts.length) {
    lines.push(`### Conflicts (${conflicts.length})`, "", "Resolve each one on this branch, then the next sync seals your resolution:", "");
    for (const row of conflicts) lines.push(`- \`${repoPathOf(target, row.path)}\`: ${row.note ?? `${row.markers ?? 1} conflict marker${(row.markers ?? 1) === 1 ? "" : "s"} in the file`}`);
    lines.push("");
  }
  if (kept.length) {
    lines.push(`### Hand edits kept (${kept.length})`, "");
    for (const row of kept) lines.push(`- \`${repoPathOf(target, row.path)}\` (${row.result})`);
    lines.push("");
  }
  if (input.overwritten.length) {
    lines.push(`### Hand edits this pull request overwrites (${input.overwritten.length})`, "", "This target is `generated`: its files are written as the kit has them. Set `ownership: generated-with-custom` to keep hand edits.", "");
    for (const path of input.overwritten) lines.push(`- \`${repoPathOf(target, path)}\``);
    lines.push("");
  }
  lines.push(`### Files (${input.changes.length})`, "");
  for (const change of input.changes.slice(0, 200)) lines.push(`- \`${change.path}\` (${change.remove ? "removed" : "written"})`);
  if (input.changes.length > 200) lines.push(`- and ${input.changes.length - 200} more`);
  lines.push("");
  return lines.join("\n");
}

function digestOf(target: TrainTarget, base: string, changes: readonly TreeChange[], body: string): string {
  return createHash("sha256").update(JSON.stringify([target.id, base, changes.map((change) => [change.path, change.remove ? null : gitBlobOf(change.content ?? "")]), body])).digest("hex").slice(0, 20);
}

/* ------------------------------------------------------------------------
 * planTarget, applyTarget, runTrain.
 * --------------------------------------------------------------------- */

export function branchOf(target: TrainTarget): string {
  return target.branch ?? `lockstep/${target.id}`;
}

export async function planTarget(target: TrainTarget, context: TrainContext): Promise<TargetPlan> {
  if (target.ownership === "handwritten") return handwrittenPlan(target, context);
  const branch = branchOf(target);
  try {
    assertBranchAllowed(branch);
  } catch (error) {
    return emptyPlan(target, { kind: "blocked", why: "branch-not-allowed", detail: error instanceof Error ? error.message : String(error) }, { branch });
  }
  const { client } = context;
  const repo = parseRepo(target.repo);
  if (!client.canRead) {
    return emptyPlan(target, { kind: "blocked", why: "unreadable", detail: `no token: ${target.repo} was not read, so nothing can be planned against it. Set LOCKSTEP_GITHUB_TOKEN or GITHUB_TOKEN.` }, { branch });
  }
  const base = target.base ?? (await defaultBranch(client, repo));
  if (base === branch) return emptyPlan(target, { kind: "blocked", why: "branch-not-allowed", detail: `${branch} is the base branch of ${target.repo}` }, { branch, base });
  const state = await branchState(client, repo, target.id, branch, base);
  const onBranch = state.tip !== undefined && !state.ours;
  if (onBranch && state.baseMoved && !context.forceBranch) {
    return emptyPlan(target, {
      kind: "blocked",
      why: "human-commits-and-base-moved",
      detail: `${branch} in ${target.repo} holds a commit Lockstep did not write ("${state.human ?? "?"}") and ${base} moved since. Merge ${base} into ${branch}, then rerun.`,
    }, { branch, base, ...(state.open ? { pull: { number: state.open.number, ...(state.open.html_url ? { url: state.open.html_url } : {}) } } : {}), push: { parent: state.baseSha, parentTree: "", expectedTip: state.tip, message: "", state } });
  }
  // The human's commit is "mine" in the merge: plan on the branch tip. Otherwise plan on the base tip.
  const planOn = onBranch && !context.forceBranch ? state.tip! : state.baseSha;
  const snapshot = await snapshotAt(client, repo, planOn);
  const tree = targetTree(target, snapshot);
  const recordText = await tree.read(ARTIFACT_MANIFEST_FILE);
  if (recordText === undefined) {
    return emptyPlan(target, { kind: "blocked", why: "no-record", detail: `${repoPathOf(target, ARTIFACT_MANIFEST_FILE)} is not in ${target.repo}@${base}: run lockstep generate there and commit the kit, then sync keeps it up to date` }, { branch, base });
  }
  let previous: ArtifactManifestV2;
  try {
    previous = parseArtifactManifestJson(JSON.parse(recordText)).manifest;
  } catch (error) {
    return emptyPlan(target, { kind: "blocked", why: "unreadable", detail: `${repoPathOf(target, ARTIFACT_MANIFEST_FILE)} in ${target.repo}: ${error instanceof Error ? error.message : String(error)}` }, { branch, base });
  }

  // The version: the target's own release state moves by its level.
  const { sources, stored } = await repoSources(tree.read);
  const state0 = currentRelease(context, sources, stored);
  const required = requiredOf(target, context.set);
  // The target already holds this spec pair's release (its pull request was merged, or the branch carries it):
  // it is not released again, and its version is the one that entry gave.
  const at = state0.entries.findIndex((entry) => entry.base === context.set.base.digest && entry.head === context.set.head.digest);
  const from = at >= 0 ? (state0.entries[at + 1]?.version ?? state0.entries[at]!.version) : state0.version;
  const level = shiftedLevel(from, required, context.policy.preOneShift);
  const to = nextVersion(from, required, context.policy.preOneShift);
  const targetSet: ChangeSet = { ...context.set, kit: { ...context.set.kit, from, required, level, to } };
  const next = at >= 0 ? { state: state0, changed: false } : nextRelease(state0, targetSet, { changelog: renderNotes(context.set) }, context.today);
  const releaseText = next.changed || sources.release !== undefined ? formatRelease(next.state) : undefined;
  const headSources: KitSources = { ...sources, ...(releaseText !== undefined ? { release: releaseText } : {}) };
  const head = generateFor(context, headSources);
  const kit = await planKit(target, context, tree, head.files, previous);
  if (releaseText !== undefined && tree.blobs.get(RELEASE_FILE) !== gitBlobOf(releaseText)) kit.write[RELEASE_FILE] = releaseText;

  const changes: TreeChange[] = [
    ...Object.keys(kit.write).map((path) => ({ path: repoPathOf(target, path), content: kit.write[path]! })),
    ...kit.remove.map((path) => ({ path: repoPathOf(target, path), remove: true as const })),
  ].sort((a, b) => byPath(a.path, b.path));
  const decision = decisionOf(target, context.set);
  const version = { from, to: next.changed ? next.state.version : state0.version };
  const conflicts = kit.merges.filter((row) => row.result === "conflict" || row.result === "path-taken").length;
  const common = { level, version, merges: kit.merges, overwritten: kit.overwritten, branch, base, ...(decision ? { decision } : {}) };
  const blockedWorkflow = changes.find((change) => change.path.startsWith(WORKFLOWS));
  if (blockedWorkflow) {
    return emptyPlan(target, { kind: "blocked", why: "workflow-path", detail: `${blockedWorkflow.path} is under ${WORKFLOWS}: the train never writes a workflow file. Move the target's path, or narrow its include.` }, { ...common });
  }
  const title = titleOf(head.name, level, required, version);
  const body = bodyOf(target, context, { name: head.name, level, version, changes, merges: kit.merges, overwritten: kit.overwritten, ...(decision ? { decision } : {}) });
  const digest = digestOf(target, base, changes, body);
  const fullBody = fitBody(`${body}\n${trainMarker(target.id, digest)}\n`);
  const pull = state.open ? { number: state.open.number, ...(state.open.html_url ? { url: state.open.html_url } : {}) } : undefined;
  const message = [title, "", `Regenerated by lockstep sync from the ${oneLine(head.name)} API spec.`, ...(context.specUrl ? [`Spec change: ${context.specUrl}`] : []), "", `${TRAILER}: ${target.id}`].join("\n");
  const plan: TargetPlan = {
    ...emptyPlan(target, { kind: "none", why: "up-to-date" }),
    ...common,
    changes,
    title,
    body: fullBody,
    digest,
    ...(pull ? { pull } : {}),
    push: { parent: planOn, parentTree: snapshot.tree, expectedTip: state.tip, message, state },
  };
  if (state.open && state.tip && markerDigest(state.open.body, target.id) === digest) return { ...plan, action: { kind: "none", why: "up-to-date" } };
  if (!changes.length) return { ...plan, action: { kind: "none", why: state.open && state.tip ? "up-to-date" : "no-change-for-target" } };
  if (!state.open) {
    const closed = await closedWithDigest(client, repo, target.id, branch, base, digest);
    if (closed) return { ...plan, action: { kind: "blocked", why: "pull-closed", detail: `pull request #${closed.number} for this exact change was closed without merging. The train does not reopen it; it opens a new one when the spec changes again.` } };
  }
  return { ...plan, action: { kind: state.open ? "update-pr" : "open-pr", branch, files: changes.length, conflicts } };
}

export async function applyTarget(plan: TargetPlan, context: TrainContext): Promise<TargetPlan> {
  const { client } = context;
  const before = client.planned.length;
  const repo: RepoRef = parseRepo(plan.target.repo);
  const counted = (done: TargetPlan): TargetPlan => ({ ...done, writes: client.planned.length - before });
  if (plan.action.kind === "open-issue" || plan.action.kind === "update-issue") return applyHandwritten(plan, context);
  if (plan.action.kind === "blocked" && plan.action.why === "human-commits-and-base-moved" && plan.push?.state.open && plan.branch && plan.base) {
    await askToMergeBase(client, repo, plan.push.state.open, plan.base, plan.branch);
    return counted(plan);
  }
  if ((plan.action.kind !== "open-pr" && plan.action.kind !== "update-pr") || !plan.push || !plan.branch || !plan.base) return plan;
  // Second guard: no caller can send a plan to a branch outside lockstep/.
  assertBranchAllowed(plan.branch);
  if (plan.changes.some((change) => change.path.startsWith(WORKFLOWS))) throw new Error(`refusing to write under ${WORKFLOWS} in ${plan.target.repo}`);
  await pushCommit(client, { repo, branch: plan.branch, parent: plan.push.parent, parentTree: plan.push.parentTree, changes: plan.changes, message: plan.push.message, expectedTip: plan.push.expectedTip });
  const pull = await upsertPull(client, repo, { branch: plan.branch, base: plan.base, title: plan.title, body: plan.body, ...(plan.target.draft ? { draft: true } : {}), ...(plan.push.state.open ? { open: plan.push.state.open } : {}) });
  return counted({ ...plan, ...(pull ? { pull: { number: pull.number, ...(pull.html_url ? { url: pull.html_url } : {}) } } : {}) });
}

/** Plan and apply every target. One target failing does not stop the others; its plan says why. */
export async function runTrain(context: TrainContext): Promise<TargetPlan[]> {
  const shared: TrainContext = { ...context, kits: context.kits ?? new Map() };
  const out: TargetPlan[] = [];
  for (const target of context.manifest.targets) {
    try {
      const plan = await planTarget(target, shared);
      out.push(await applyTarget(plan, shared));
    } catch (error) {
      const message = context.client.scrub(error instanceof Error ? error.message : String(error));
      out.push(emptyPlan(target, { kind: "blocked", why: "unreadable", detail: message }, { notes: [`FAILED${error instanceof GitHubApiError ? ` (GitHub ${error.status})` : ""}: ${message}`] }));
    }
  }
  return out;
}

export function repoLabel(target: TrainTarget): string {
  return repoName(parseRepo(target.repo));
}
