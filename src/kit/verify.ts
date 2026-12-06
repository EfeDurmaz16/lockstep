/**
 * `lockstep verify` (design-pr8 2.8 and 3.9): is the committed kit what its record says, and is the record
 * what this generator writes from these inputs?
 *
 * Layer A, the record, needs no generation: every file artifact-manifest.json lists is compared with the
 * pristine bytes it records, and the inputs as the kit holds them are compared with the recorded digests. It
 * answers "did a person or an input change something" with any Lockstep version.
 *
 * Layer B, the fixed point, runs only when the running generator is expected to write the same bytes as the
 * one that wrote the record (sameOutput): the kit is generated in memory from the current inputs and each
 * file is compared with the record. It tells a stale file (an input moved, or the generator is not a fixed
 * point) from a hand edit. Unlike the design's first text it also runs when an input changed, so a spec edit
 * names every file it rewrites.
 *
 * A hand edit fails until it is sealed (decision 10, F7). generate seals the edits it keeps in
 * `.lockstep/custom.json` (kit/ownership.ts, kit/merge.ts): an edit the seal names, on the recorded bytes and
 * with the committed bytes, is `custom`; a generated file the seal says was deleted on purpose is
 * `custom-deleted`. A file holding the merge's conflict markers, or waiting beside its `.lockstep-new`, is
 * `conflict` until the user resolves it and generate runs once more. A recorded file the user owns through
 * `.lockstepignore` or `ownership.user` is never drift.
 */
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isTrustedLockstepActionPin, LOCKSTEP_ACTION_REPOSITORY, parseLockstepActionPin } from "../ci-workflow.js";
import { makeFinding } from "../findings/fingerprint.js";
import { kitSurfaceOf } from "../findings/legacy/verify.js";
import type { Finding, Severity } from "../findings/types.js";
import { describeGenerator, generatorRef, sameOutput, type GeneratorRef } from "../generator-identity.js";
import { graphOfView, legacyApi } from "../graph/legacy.js";
import { isGraphqlSource } from "../graphql.js";
import { LOCKFILE_NAME, lockOfText } from "../lock/v2.js";
import { loadProjectFile, type ProjectConfig } from "../project.js";
import { RUNTIME_STAMP_FILE, userOwnedOfStamp } from "../emit/vendor.js";
import { generateKit, isRetiredKitFile, retiredKitFilesIn } from "./generate.js";
import { inputDigests, inputsOf, PROJECT_FILE, projectLoadOptions, readKitSources, type GenerationInputs, type InputDigests, type Invocation } from "./inputs.js";
import { ARTIFACT_MANIFEST_FILE, readArtifactManifest, sha256Hex as sha256, type ArtifactManifestV2 } from "./manifest.js";
import type { McpMode } from "./options.js";
import { classify, hasConflictMarkers, INPUT_FILES, isUntracked, NEW_SUFFIX, ownershipOf, readSeal, type CustomSeal } from "./ownership.js";
import { treeOfDir, treeOfFiles, type KitTree } from "./tree.js";

export type FileState = "clean" | "custom" | "custom-deleted" | "stale" | "edited" | "missing" | "orphaned" | "untracked" | "conflict" | "unreadable";
export type KitState = "clean" | "custom" | "drift" | "generator-upgrade";
export type InputName = "spec" | "project" | "lock" | "release" | "pins";

export interface VerifyRow {
  path: string;
  state: FileState;
  detail: string;
}

export interface VerifyReportV2 {
  format: 2;
  ok: boolean;
  state: KitState;
  kit: string;
  spec: string;
  record: "v2" | "v1" | "missing" | "invalid";
  generator: { recorded?: GeneratorRef; running: GeneratorRef; sameOutput: boolean };
  /** Inputs whose digest differs from the record. */
  inputsChanged: InputName[];
  /**
   * `generated`: files the record lists. clean + custom + drifted = generated + the rows for paths the record
   * does not list (untracked files, files a fresh generation adds), so "124 of 42" cannot be printed.
   */
  files: { generated: number; clean: number; custom: number; drifted: number };
  /** Every row that is not clean. */
  rows: VerifyRow[];
  /** Commands that bring the kit back, in order. Each starts with "lockstep ". Read by bench (drift-matrix/DM-12). */
  fix: string[];
  /** One per drifted row and per changed input layer B could not check; tool "verify", evidence class "artifact-diff". */
  findings: Finding[];
  notes: string[];
}

/**
 * The seal of the hand edits generate merged (K2 fills it from kit/pristine.ts). Hashes are sha256 hex.
 * `edits`: path to the edit, made on the recorded pristine bytes `base`, whose committed bytes are `mine`.
 * `deletes`: generated files the user deleted on purpose.
 */
export interface SealView {
  readonly edits: ReadonlyMap<string, { readonly base: string; readonly mine: string }>;
  readonly deletes: ReadonlySet<string>;
}

export interface VerifyOptions {
  kitDir: string;
  /** Where the user ran the command; report paths are relative to it. */
  cwd: string;
  strict?: boolean;
  specOverride?: string;
  projectPath?: string;
  /** The project the caller resolved (the CLI's --config rule); null: none. Absent: resolved from cwd. */
  project?: ProjectConfig | null;
  /** Where the command was typed, when a script runner moved the process. Default cwd. */
  invoked?: string;
  mcpMode?: McpMode;
  sanitizeIds?: boolean;
  /** The command that regenerates this kit as the user would type it. Default "lockstep generate". */
  generateCommand?: string;
  /** K2's hook: sealed edits are `custom`, not drift. */
  seal?: SealView;
  /** The generator checking the kit. Default the running one. */
  running?: GeneratorRef;
}

const INPUT_NAMES: readonly InputName[] = ["spec", "project", "lock", "release", "pins"];
const INPUT_TEXT: Record<InputName, string> = {
  spec: "the spec",
  project: "the project file",
  lock: LOCKFILE_NAME,
  release: "the release state",
  pins: "the Lockstep action pin in ci/lockstep.yml",
};
const WORKFLOW = "ci/lockstep.yml";
const STORED_SPECS = new Set(["openapi.yaml", "schema.graphql"]);
const DRIFT: ReadonlySet<FileState> = new Set(["stale", "edited", "missing", "orphaned", "untracked", "conflict", "unreadable"]);
/** States `lockstep generate` repairs. Orphaned and untracked files are removed or kept by the user. */
const REGENERATE: ReadonlySet<FileState> = new Set(["stale", "edited", "missing", "conflict", "unreadable"]);
/** Interpreter caches appear when the kit runs locally and are never committed. */
const LOCAL_ONLY = new Set(["__pycache__", ".DS_Store"]);
const SEVERITY: Record<FileState, Severity> = {
  clean: "info",
  custom: "info",
  "custom-deleted": "info",
  stale: "medium",
  edited: "medium",
  missing: "medium",
  orphaned: "low",
  untracked: "low",
  conflict: "high",
  unreadable: "medium",
};


function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** A path relative to where verify ran, so reports never carry the machine's layout. */
function display(cwd: string, path: string): string {
  const rel = relative(real(cwd), real(path)).split(sep).join("/");
  return rel === "" ? "." : rel;
}

function quote(path: string): string {
  return /^[A-Za-z0-9._/@+-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
}

/**
 * The inputs verify regenerates the kit from: the ones generate resolves for it (resolveInputs' rules over the
 * kit folder). A lock that does not parse is left out, and its file is reported.
 */
export function verifyInputs(kitDir: string, invocation: Invocation): GenerationInputs {
  const { lock, ...withoutLock } = readKitSources(kitDir);
  let lockValid = lock !== undefined;
  if (lock !== undefined) {
    try {
      lockOfText(lock);
    } catch {
      lockValid = false;
    }
  }
  return inputsOf(lockValid ? { ...withoutLock, lock: lock! } : withoutLock, invocation);
}

/** A lockstep.yaml above the kit whose generate.out is this kit. Then the kit's own spec copy is not the real input. */
export function findParentProject(kitDir: string): ProjectConfig | undefined {
  const kit = real(kitDir);
  let dir = dirname(kit);
  for (let depth = 0; depth < 8; depth += 1) {
    for (const name of ["lockstep.yaml", "lockstep.yml", "lockstep.json"]) {
      const path = join(dir, name);
      if (!existsSync(path)) continue;
      try {
        const project = loadProjectFile(path);
        if (real(project.generateOut) === kit) return project;
      } catch {
        // an unreadable parent project file is not this check's business
      }
    }
    if (existsSync(join(dir, ".git"))) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

type Committed = { kind: "file"; text: string; sha: string } | { kind: "absent" } | { kind: "unreadable"; reason: string };

/**
 * The committed file. `known` is a fresh generation's bytes for the path with the sha256 its record already
 * computed: committed bytes equal to them take that digest instead of hashing the file again.
 */
function committedOf(tree: KitTree, kit: string, path: string, known?: { text: string; sha: string }): Committed {
  const text = tree.read(path);
  if (text !== undefined) return { kind: "file", text, sha: known && known.text === text ? known.sha : sha256(text) };
  try {
    const stat = lstatSync(join(kit, path));
    return { kind: "unreadable", reason: stat.isSymbolicLink() ? "is a symlink" : "is not a regular file" };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
    return { kind: "unreadable", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** The seal the kit holds, as verify reads it. A seal that does not parse seals nothing, and says so. */
export function sealViewOf(seal: CustomSeal): SealView {
  const edits = new Map<string, { base: string; mine: string }>();
  const deletes = new Set<string>();
  for (const [path, entry] of Object.entries(seal.files)) {
    if (entry.kind === "edit" && entry.mine) edits.set(path, { base: entry.base, mine: entry.mine });
    else if (entry.kind === "delete") deletes.add(path);
  }
  return { edits, deletes };
}

/** The legacy view generation reads, loaded the way generate loads it for these inputs. */
function viewOf(inputs: GenerationInputs, specOverride: string | undefined) {
  const graphqlName = !specOverride && isGraphqlSource(inputs.spec.input) ? inputs.project?.name : undefined;
  return legacyApi(inputs.spec.input, { text: inputs.spec.text, ...projectLoadOptions(inputs.project), ...(graphqlName ? { graphqlName } : {}) });
}

/** Layer B: the kit these inputs generate now, in memory. */
/** path to sha256 from a fresh generation's own artifact-manifest.json (empty without one, or when it does not parse). */
function freshDigests(fresh: Record<string, string> | undefined): Map<string, string> {
  const text = fresh?.[ARTIFACT_MANIFEST_FILE];
  if (text === undefined) return new Map();
  try {
    const record = JSON.parse(text) as { files?: { path?: unknown; sha256?: unknown }[] };
    return new Map((record.files ?? []).flatMap((file) => (typeof file.path === "string" && typeof file.sha256 === "string" ? [[file.path, file.sha256] as const] : [])));
  } catch {
    return new Map();
  }
}

/** A fresh generation's files, and the user-owned ones among them (hooks stubs, design-pr6): the record never lists those. */
function freshKit(inputs: GenerationInputs, specOverride: string | undefined): { files: Record<string, string>; userOwned: ReadonlySet<string> } {
  const view = viewOf(inputs, specOverride);
  const files: Record<string, string> = {};
  const userOwned = new Set<string>();
  for (const file of generateKit(graphOfView(view), inputs, { view }).files()) {
    files[file.path] = file.text();
    if (file.ownership === "user") userOwned.add(file.path);
  }
  return { files, userOwned };
}

function changedText(names: readonly InputName[]): string {
  return `${names.join(", ")} changed since generation`;
}

/** Compare the committed kit with its record, and the record with a fresh generation. */
export function verifyKit(options: VerifyOptions): VerifyReportV2 {
  const cwd = options.cwd;
  const kit = resolve(cwd, options.kitDir);
  const running = options.running ?? generatorRef();
  const generate = options.generateCommand ?? "lockstep generate";
  const tree = existsSync(kit) ? treeOfDir(kit) : treeOfFiles({});
  const read = readArtifactManifest(tree);
  const invocation: Invocation = {
    cwd,
    ...(options.invoked ? { invoked: options.invoked } : {}),
    ...(options.project !== undefined ? { project: options.project } : {}),
    ...(options.projectPath ? { projectPath: options.projectPath } : {}),
    ...(options.specOverride ? { specOverride: options.specOverride } : {}),
    ...(options.mcpMode ? { mcpMode: options.mcpMode } : {}),
    sanitizeIds: options.sanitizeIds ?? true,
    generator: running,
  };
  const kitDisplay = display(cwd, kit);

  if (!read.ok) {
    let specDisplay = options.specOverride ? display(cwd, options.specOverride) : "";
    try {
      specDisplay = display(cwd, verifyInputs(kit, invocation).spec.input);
    } catch {
      // the record is the problem this run reports
    }
    const fix = [generate];
    return {
      format: 2,
      ok: false,
      state: "drift",
      kit: kitDisplay,
      spec: specDisplay,
      record: read.problem,
      generator: { running, sameOutput: false },
      inputsChanged: [],
      files: { generated: 0, clean: 0, custom: 0, drifted: 0 },
      rows: [],
      fix,
      findings: [
        makeFinding({
          code: "LS-VERIFY-RECORD",
          tool: "verify",
          kind: `record-${read.problem}`,
          claim: `${ARTIFACT_MANIFEST_FILE} is ${read.problem}: hand edits cannot be told from input drift.`,
          blame: "sdk",
          subject: "kit",
          evidence: [{ class: "artifact-diff", source: "kit", file: ARTIFACT_MANIFEST_FILE, excerpt: read.detail }],
          severity: "medium",
          confidence: "certain",
          anchors: [`file:${ARTIFACT_MANIFEST_FILE}`],
          fix: { summary: "Regenerate the kit and commit it.", command: fix.join(" && ") },
        }),
      ],
      notes: [`${read.detail}; ${generate} writes it`],
    };
  }

  const manifest: ArtifactManifestV2 = read.manifest;
  const inputs = verifyInputs(kit, invocation);
  let sealProblem: string | undefined;
  let seal: SealView | undefined = options.seal;
  if (!seal) {
    try {
      seal = sealViewOf(readSeal(tree));
    } catch (error) {
      sealProblem = error instanceof Error ? error.message : String(error);
    }
  }
  const ownership = ownershipOf(tree, manifest.files.map((file) => file.path), manifest, inputs.project);
  const current: InputDigests = inputDigests(inputs, (path) => tree.read(path));
  const inputsChanged = read.from === 2 ? INPUT_NAMES.filter((name) => current[name] !== manifest.inputs[name]) : [];
  // A record that names this very build (its tree) with another contract was edited: a real record carries the
  // contract of the build that wrote it. It is checked as this build's own output, so an edit it hides is found.
  const forged = Boolean(manifest.generator.tree && running.tree && manifest.generator.tree === running.tree && manifest.generator.contract !== running.contract);
  const same = forged || sameOutput(manifest.generator, running);
  const freshRun = same ? freshKit(inputs, options.specOverride) : undefined;
  const fresh = freshRun?.files;
  const freshSha = freshDigests(fresh);
  /** The sha256 of what a fresh generation writes at a path: from its record, hashed only when the record lacks it. */
  const wantSha = (path: string, want: string): string => freshSha.get(path) ?? sha256(want);
  const generatorDiffers = !sameGenerator(manifest.generator, running);
  const staleWhy = inputsChanged.length
    ? changedText(inputsChanged)
    : `the record and a fresh generation disagree${generatorDiffers ? ` (generated by ${describeGenerator(manifest.generator)}, checked by ${describeGenerator(running)})` : ""}`;
  const specIsKitFile = (path: string): boolean => STORED_SPECS.has(path) && real(resolve(inputs.spec.input)) === real(join(kit, path));
  const lockProblem = (): string | undefined => {
    const text = tree.read(LOCKFILE_NAME);
    if (text === undefined) return undefined;
    try {
      lockOfText(text);
      return undefined;
    } catch (error) {
      return `${LOCKFILE_NAME} does not parse (${error instanceof Error ? error.message : String(error)}); git checkout -- ${LOCKFILE_NAME}, or delete it to re-derive names`;
    }
  };
  /** Without layer B: a file that is also an input the record says moved. */
  const inputFileWhy = (path: string): string | undefined => {
    if (path === PROJECT_FILE) return `${PROJECT_FILE} changed since generation; it is your file, and ${generate} records it`;
    if (path === LOCKFILE_NAME && inputsChanged.includes("lock")) return changedText(["lock"]);
    if (path === WORKFLOW && inputsChanged.includes("pins")) return changedText(["pins"]);
    if (specIsKitFile(path) && inputsChanged.includes("spec")) return changedText(["spec"]);
    return undefined;
  };

  const rows: VerifyRow[] = [];
  const counts = { clean: 0, custom: 0 };
  const listed = new Set(manifest.files.map((file) => file.path));
  for (const entry of manifest.files) {
    const path = entry.path;
    const want = fresh?.[path];
    const knownSha = want !== undefined ? freshSha.get(path) : undefined;
    const committed = committedOf(tree, kit, path, want !== undefined && knownSha !== undefined ? { text: want, sha: knownSha } : undefined);
    const push = (state: FileState, detail: string): void => {
      if (state === "clean") counts.clean += 1;
      else if (state === "custom" || state === "custom-deleted") {
        counts.custom += 1;
        rows.push({ path, state, detail });
      } else rows.push({ path, state, detail });
    };
    if (committed.kind === "unreadable") {
      push("unreadable", `${committed.reason}; verify does not follow it`);
      continue;
    }
    const owner = classify(path, ownership);
    if (owner === "ignored" || owner === "user") {
      // The user's by .lockstepignore or ownership.user: generation never writes it, so it is never drift.
      const why = owner === "ignored" ? ".lockstepignore" : "ownership.user";
      if (committed.kind === "absent") push("custom-deleted", `yours by ${why}; generation does not write it`);
      else if (committed.kind === "file" && committed.sha !== entry.sha256) push("custom", `yours by ${why}; generation does not write it`);
      else push("clean", "");
      continue;
    }
    if (committed.kind === "absent") {
      if (seal?.deletes.has(path)) push("custom-deleted", "deleted on purpose; the seal records it");
      else if (fresh && want === undefined) push("stale", `the inputs no longer generate it; ${generate} updates the record`);
      else push("missing", `deleted by hand: generation writes this file, and ${generate} restores it`);
      continue;
    }
    if (committed.sha === entry.sha256) {
      // The seal says this file carries a hand edit, but it holds the generated bytes: something overwrote the
      // edit (or the user reverted it). Say so; staying green would hide a lost edit.
      const lostEdit = INPUT_FILES.has(path) ? undefined : seal?.edits.get(path);
      if (lostEdit && lostEdit.mine !== committed.sha) {
        push("stale", `.lockstep/custom.json seals a hand edit this file no longer holds (overwritten, or reverted by hand); restore it from git history, or run ${generate} to drop the seal`);
        continue;
      }
      if (seal?.deletes.has(path)) {
        push("stale", `.lockstep/custom.json records this file as deleted on purpose, but it is back; delete it again, or run ${generate} to drop the seal`);
        continue;
      }
      if (fresh && want === undefined) push("orphaned", `an earlier generation wrote it; generation no longer does: git rm ${quote(path)}`);
      else if (want !== undefined && wantSha(path, want) !== entry.sha256) push("stale", staleWhy);
      else push("clean", "");
      continue;
    }
    // The committed bytes differ from the record. A conflict generate left is open until the user resolves it.
    if (hasConflictMarkers(committed.text)) {
      push("conflict", `holds the merge's conflict markers; resolve them, then run ${generate}`);
      continue;
    }
    if (tree.read(`${path}${NEW_SUFFIX}`) !== undefined) {
      push("conflict", `the new generated bytes wait in ${path}${NEW_SUFFIX}; merge them by hand, delete that file, then run ${generate}`);
      continue;
    }
    // The seal names the edits generate kept or merged; an input file is never sealed.
    const sealed = INPUT_FILES.has(path) ? undefined : seal?.edits.get(path);
    if (sealed && sealed.base === entry.sha256 && sealed.mine === committed.sha) {
      push("custom", "a sealed edit on the recorded bytes");
      continue;
    }
    if (path === LOCKFILE_NAME) {
      const problem = lockProblem();
      if (problem) {
        push("edited", problem);
        continue;
      }
    }
    if (path === WORKFLOW) {
      const pin = parseLockstepActionPin(committed.text);
      if (pin && !isTrustedLockstepActionPin(pin)) {
        const official = want !== undefined ? parseLockstepActionPin(want) : undefined;
        push("edited", `action pin ${pin} is not in ${LOCKSTEP_ACTION_REPOSITORY}; regeneration writes ${official ?? "the default pin"}`);
        continue;
      }
    }
    if (want !== undefined && wantSha(path, want) === committed.sha) {
      // What a fresh generation writes: an input moved and the record is behind.
      push("stale", path === PROJECT_FILE ? `${PROJECT_FILE} changed since generation; it is your file, and ${generate} records it` : staleWhy);
      continue;
    }
    const inputWhy = fresh ? (path === PROJECT_FILE ? `${PROJECT_FILE} changed since generation; it is your file, and ${generate} records it` : undefined) : inputFileWhy(path);
    if (inputWhy) {
      push("stale", inputWhy);
      continue;
    }
    const lineEndings = sha256(committed.text.replace(/\r\n/g, "\n")) === entry.sha256;
    push("edited", lineEndings
      ? "only line endings differ (git core.autocrlf?)"
      : `edited by hand after generation and not sealed: ${generate} keeps and seals it, or git checkout -- ${quote(path)} drops it`);
  }

  // Paths the record does not list.
  let extra = 0;
  if (fresh) {
    for (const path of Object.keys(fresh).sort()) {
      // A user-owned file (a hooks stub) is the user's once written: the record does not list it, and it is never drift.
      if (listed.has(path) || path === ARTIFACT_MANIFEST_FILE || freshRun?.userOwned.has(path)) continue;
      const committed = committedOf(tree, kit, path);
      extra += 1;
      rows.push({
        path,
        state: "stale",
        detail: committed.kind === "absent"
          ? `generation now writes it (${staleWhy}); ${generate} adds it`
          : `generation now writes it and the record does not list it (${staleWhy})`,
      });
    }
  }
  // The user-owned files (hooks stubs) the kit's runtime stamp names, when the record vouches for the stamp's bytes:
  // without a fresh generation, this is how verify knows a hooks file is the user's and not an untracked addition.
  const stampOwned = userOwnedOfStamp(tree.read(RUNTIME_STAMP_FILE), manifest.files.find((file) => file.path === RUNTIME_STAMP_FILE)?.sha256);
  for (const dir of ownership.owned) {
    for (const path of tree.list(`${dir}/`)) {
      if (fresh?.[path] !== undefined || stampOwned.has(path) || !isUntracked(path, ownership) || isRetiredKitFile(path) || path.split("/").some((part) => LOCAL_ONLY.has(part))) continue;
      extra += 1;
      rows.push({ path, state: "untracked", detail: `generation never wrote it, and it would ship in the package: git rm ${quote(path)}, add it to .lockstepignore, or move it to custom/` });
    }
  }
  // A file an earlier Lockstep release wrote and no release writes now (the CLI and MCP modules PR 7 replaced, an old
  // IR) is orphaned whether or not the record still names it: generate keeps an edited one, or one no record names,
  // and rewrites the record without it. A recorded one was judged above.
  for (const path of retiredKitFilesIn(kit)) {
    if (listed.has(path) || fresh?.[path] !== undefined || classify(path, ownership) === "ignored") continue;
    extra += 1;
    rows.push({ path, state: "orphaned", detail: `an earlier Lockstep release wrote it; no release writes it now: git rm ${quote(path)}` });
  }
  rows.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

  const drifted = rows.filter((row) => DRIFT.has(row.state));
  const state: KitState = drifted.length || (!fresh && inputsChanged.length)
    ? "drift"
    : !same
      ? "generator-upgrade"
      : counts.custom
        ? "custom"
        : "clean";
  const fix = state === "generator-upgrade" || (state === "drift" && (drifted.some((row) => REGENERATE.has(row.state)) || (!fresh && inputsChanged.length)))
    ? [generate]
    : [];

  const notes: string[] = [];
  if (forged) notes.push(`${ARTIFACT_MANIFEST_FILE} names this build's tree (${running.tree}) with generator contract ${manifest.generator.contract}, but this build is contract ${running.contract}: the record was edited, so the kit was checked as this build's output`);
  if (sealProblem) notes.push(`${sealProblem}: no hand edit is sealed until ${generate} rewrites it`);
  if (read.from === 1) {
    notes.push(`${ARTIFACT_MANIFEST_FILE} is format 1 (written by ${describeGenerator(manifest.generator)}): it records no input digests, so only the files are checked; ${generate} rewrites it as format 2`);
  }
  const committedWorkflow = tree.read(WORKFLOW);
  const committedPin = committedWorkflow !== undefined ? parseLockstepActionPin(committedWorkflow) : undefined;
  if (committedPin && !isTrustedLockstepActionPin(committedPin)) {
    notes.push(`${WORKFLOW} runs ${committedPin}, which is not the Lockstep action (${LOCKSTEP_ACTION_REPOSITORY}); its nightly job would hold LOCKSTEP_TOKEN`);
  }
  const loose = drifted.filter((row) => row.state === "orphaned" || row.state === "untracked");
  if (loose.length) notes.push(`git rm ${loose.map((row) => quote(kitDisplay === "." ? row.path : `${kitDisplay}/${row.path}`)).join(" ")} removes the files generation does not write`);
  if (inputs.project?.path && real(dirname(inputs.project.path)) === real(kit)) {
    const parent = findParentProject(kit);
    if (parent?.spec && real(resolve(parent.spec)) !== real(resolve(inputs.spec.input))) {
      notes.push(
        `${display(cwd, parent.path)} generates this kit from ${display(cwd, parent.spec)}; this run compared the kit with its own copy, ${display(cwd, inputs.spec.input)}. ` +
        `Run lockstep verify in ${display(cwd, dirname(parent.path))} to gate the real spec.`,
      );
    }
  }

  const findings: Finding[] = drifted.map((row) =>
    makeFinding({
      code: `LS-VERIFY-${row.state.toUpperCase()}`,
      tool: "verify",
      kind: row.state,
      claim: `${row.path} is ${row.state}: ${row.detail.split("\n")[0]!.replace(/[.\s]+$/, "")}.`,
      blame: "sdk",
      subject: kitSurfaceOf(row.path),
      evidence: [{ class: "artifact-diff", source: "kit", file: row.path, excerpt: row.detail }],
      severity: SEVERITY[row.state],
      confidence: "certain",
      anchors: [`file:${row.path}`],
      ...(fix.length ? { fix: { summary: "Regenerate the kit and commit it.", command: fix.join(" && ") } } : {}),
    }),
  );
  if (!fresh) {
    for (const name of inputsChanged) {
      findings.push(makeFinding({
        code: "LS-VERIFY-INPUT-CHANGED",
        tool: "verify",
        kind: "input-changed",
        claim: `${INPUT_TEXT[name]} changed since generation, and this Lockstep cannot regenerate the record's bytes to show which files it moves.`,
        blame: "sdk",
        subject: "kit",
        evidence: [{ class: "artifact-diff", source: "kit", file: ARTIFACT_MANIFEST_FILE, excerpt: `inputs.${name} ${manifest.inputs[name] ?? "null"} recorded, ${current[name] ?? "null"} now` }],
        severity: "medium",
        confidence: "certain",
        anchors: [`input:${name}`],
        fix: { summary: "Regenerate the kit and commit it.", command: generate },
      }));
    }
  }

  const report: VerifyReportV2 = {
    format: 2,
    ok: false,
    state,
    kit: kitDisplay,
    spec: display(cwd, inputs.spec.input),
    record: read.from === 2 ? "v2" : "v1",
    generator: { recorded: manifest.generator, running, sameOutput: same },
    inputsChanged,
    files: { generated: manifest.files.length, clean: counts.clean, custom: counts.custom, drifted: drifted.length },
    rows,
    fix,
    findings,
    notes,
  };
  if (counts.clean + counts.custom + drifted.length !== manifest.files.length + extra) {
    throw new Error(`verify: counts do not add up (${counts.clean} clean, ${counts.custom} custom, ${drifted.length} drifted, ${manifest.files.length} recorded, ${extra} unlisted)`);
  }
  report.ok = verifyExitCode(report, options.strict ?? false) === 0;
  return report;
}

/** Same build: the record names this very generator. */
function sameGenerator(a: GeneratorRef, b: GeneratorRef): boolean {
  return a.version === b.version && a.contract === b.contract && a.commit === b.commit && a.tree === b.tree;
}

/** 2: the kit has no usable record. 1: drift, or a generator upgrade under --strict. 0 otherwise. */
export function verifyExitCode(report: VerifyReportV2, strict: boolean): 0 | 1 | 2 {
  if (report.record === "missing" || report.record === "invalid") return 2;
  if (report.state === "drift") return 1;
  if (report.state === "generator-upgrade" && strict) return 1;
  return 0;
}

function total(report: VerifyReportV2): number {
  return report.files.clean + report.files.custom + report.files.drifted;
}

function generatorLine(report: VerifyReportV2): string {
  const recorded = report.generator.recorded;
  return recorded
    ? `generated by ${describeGenerator(recorded)}, checked by ${describeGenerator(report.generator.running)}`
    : `checked by ${describeGenerator(report.generator.running)}`;
}

/** Terminal output: a header, the inputs that moved, the generators, one row per file that is not clean, then the fix. */
export function formatVerify(report: VerifyReportV2): string {
  const lines: string[] = [];
  const notes = report.notes.map((note) => `note: ${note}`);
  if (report.record === "missing" || report.record === "invalid") {
    lines.push(`verify: kit ${report.kit} has no usable generation record (${ARTIFACT_MANIFEST_FILE} is ${report.record}); hand edits cannot be told from input drift`);
    lines.push(`  ${"generator".padEnd(9)} ${generatorLine(report)}`);
    lines.push(...notes, "", "fix:", ...report.fix.map((command) => `  ${command}`));
    return `${lines.join("\n")}\n`;
  }
  if (report.state === "clean") {
    lines.push(`verify: kit ${report.kit} matches ${report.spec} (${report.files.clean} files, ${describeGenerator(report.generator.running)})`, ...notes);
    return `${lines.join("\n")}\n`;
  }
  if (report.state === "custom") {
    lines.push(`verify: kit ${report.kit} matches ${report.spec}; ${report.files.custom} of ${report.files.generated} files carry sealed edits`, ...notes);
    for (const row of report.rows) lines.push(`  ${row.path}  ${row.state}`);
    return `${lines.join("\n")}\n`;
  }
  if (report.state === "generator-upgrade") {
    lines.push(`verify: kit ${report.kit} matches its record, which another generator wrote: ${generatorLine(report)}`);
    lines.push(`  ${report.files.clean + report.files.custom} of ${report.files.generated} files match the record. ${report.fix[0] ?? "lockstep generate"} moves the kit to ${describeGenerator(report.generator.running)}.`);
    if (!report.ok) lines.push("  --strict fails a kit another generator wrote.");
    lines.push(...notes);
    return `${lines.join("\n")}\n`;
  }
  lines.push(`verify: kit ${report.kit} is out of sync with ${report.spec}: ${report.files.drifted} of ${total(report)} files drifted`);
  for (const name of report.inputsChanged) lines.push(`  ${name.padEnd(9)} ${INPUT_TEXT[name]} changed since generation`);
  lines.push(`  ${"generator".padEnd(9)} ${generatorLine(report)}`);
  if (report.rows.length) {
    lines.push("");
    const width = Math.min(48, Math.max(4, ...report.rows.map((row) => row.path.length)));
    lines.push(`  ${"FILE".padEnd(width)}  ${"STATE".padEnd(10)}  DETAIL`);
    for (const row of report.rows) lines.push(`  ${row.path.padEnd(width)}  ${row.state.padEnd(10)}  ${row.detail}`);
  }
  const edited = report.rows.filter((row) => row.state === "edited");
  if (edited.length) {
    lines.push("");
    lines.push(`  ${edited.length} file${edited.length === 1 ? " was" : "s were"} edited by hand and not sealed. ${report.fix[0] ?? "lockstep generate"} keeps and seals ${edited.length === 1 ? "it" : "them"}; a change the spec or lockstep.yaml (naming, overlay) can express belongs there.`);
  }
  if (notes.length) lines.push("", ...notes);
  if (report.fix.length) lines.push("", "fix:", ...report.fix.map((command) => `  ${command}`));
  return `${lines.join("\n")}\n`;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

/** Markdown for a GitHub job summary or a PR comment body. */
export function formatVerifyMarkdown(report: VerifyReportV2): string {
  const lines: string[] = [];
  const notes = report.notes.flatMap((note) => [`> Note: ${cell(note)}`, ""]);
  const fix = report.fix.length ? ["Fix:", "", "```sh", ...report.fix, "```", ""] : [];
  if (report.record === "missing" || report.record === "invalid") {
    lines.push(`### Lockstep verify: no generation record`, "", `Kit \`${report.kit}\` has no usable \`${ARTIFACT_MANIFEST_FILE}\` (${report.record}).`, "", ...notes, ...fix);
    return `${lines.join("\n")}\n`;
  }
  if (report.state === "clean" || report.state === "custom") {
    lines.push(`### Lockstep verify: in sync`, "", `Kit \`${report.kit}\` matches \`${report.spec}\` (${report.files.clean} files${report.files.custom ? `, ${report.files.custom} with sealed edits` : ""}).`, "", ...notes);
    return `${lines.join("\n")}\n`;
  }
  if (report.state === "generator-upgrade") {
    lines.push(`### Lockstep verify: generator upgrade`, "", `Kit \`${report.kit}\` matches its record. ${cell(generatorLine(report))[0]!.toUpperCase()}${cell(generatorLine(report)).slice(1)}.`, "", ...notes, ...fix);
    return `${lines.join("\n")}\n`;
  }
  lines.push(`### Lockstep verify: ${report.files.drifted} of ${total(report)} files drifted`, "");
  lines.push(`Kit \`${report.kit}\` is out of sync with \`${report.spec}\`.`, "");
  if (report.inputsChanged.length) lines.push(`Inputs changed since generation: ${report.inputsChanged.join(", ")}.`, "");
  lines.push(`${generatorLine(report)[0]!.toUpperCase()}${generatorLine(report).slice(1)}.`, "");
  if (report.rows.length) {
    lines.push("| File | State | Detail |", "| --- | --- | --- |");
    for (const row of report.rows) lines.push(`| \`${cell(row.path)}\` | ${row.state} | ${cell(row.detail)} |`);
    lines.push("");
  }
  lines.push(...notes, ...fix);
  return `${lines.join("\n")}\n`;
}
