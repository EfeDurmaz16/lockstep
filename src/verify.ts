import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { McpMode } from "./kit/options.js";
import { generateKit, isRetiredKitFile, kitFiles, retiredKitFilesIn } from "./kit/generate.js";
import { inputsOf, projectLoadOptions, readKitSources, type GenerationInputs } from "./kit/inputs.js";
import { isGraphqlSource } from "./graphql.js";
import type { ApiIR } from "./ir.js";
import { LOCKFILE_NAME, lockOfText, type LockV2 } from "./lock/v2.js";
import type { LockfileV1 } from "./lock/v1-types.js";
import { graphOfView, legacyApi } from "./graph/legacy.js";
import { loadProjectFile, type ProjectConfig } from "./project.js";
import { parseArtifactManifest, type ArtifactManifest } from "./release-artifacts.js";
import { readRegularFileWithin } from "./safe-write.js";
import {
  LOCKSTEP_ACTION_REPOSITORY,
  isTrustedLockstepActionPin,
  parseLockstepActionPin,
  readCommittedLockstepActionPin,
} from "./ci-workflow.js";
import { describeGenerator, lockstepVersion, type GeneratorIdentity } from "./generator-identity.js";

/**
 * `lockstep verify` is the drift gate. It regenerates the kit in memory from
 * the committed spec, project file, and lockfile, then compares every byte with
 * what is committed. `artifact-manifest.json` is the generation record: it
 * says which bytes generation wrote, so a file that differs from the record was
 * edited by hand, and a file that matches the record but not a fresh
 * regeneration is stale because an input moved.
 */

/** Why a committed file differs from a fresh regeneration. */
export type DriftCause =
  /** The spec changed since the kit was generated. */
  | "spec"
  /** The kit's own lockstep.yaml changed since the kit was generated. */
  | "project"
  /** lockstep.lock changed since the kit was generated. */
  | "lockfile"
  /** The Lockstep action pin in ci/lockstep.yml changed since the kit was generated. */
  | "action-pin"
  /** ci/lockstep.yml runs the Lockstep action from a repository other than Lockstep's. */
  | "untrusted-action"
  /** No recorded input moved: a different Lockstep version, or settings outside the kit. */
  | "generator"
  /** The committed bytes differ from the generation record: someone edited the file. */
  | "hand-edit"
  /** Generation never wrote the file, in a directory it owns: someone added it. */
  | "hand-added"
  /** The kit has no usable generation record, so the cause cannot be told apart. */
  | "unknown";

export type DriftState =
  /** Committed, but regeneration writes different bytes. */
  | "stale"
  /** Edited after generation. Regeneration overwrites the edit. */
  | "edited"
  /** Regeneration writes it, but it is not committed. */
  | "missing"
  /** Recorded by an earlier generation, no longer generated, still committed. */
  | "orphaned"
  /** Present, but a symlink, directory, or otherwise not a regular file. */
  | "unreadable"
  /** In a directory generation owns (dist/, src/<package>/), but generation never wrote it. It would ship in the package. */
  | "untracked";

export interface DriftRow {
  path: string;
  state: DriftState;
  cause: DriftCause;
  detail: string;
}

export type InputState = "unchanged" | "changed" | "unrecorded" | "outside-kit";

export interface VerifyInputs {
  spec: InputState;
  project: InputState;
  lockfile: InputState;
  /** The Lockstep action pin in ci/lockstep.yml, against the one the record names. */
  actionPin: InputState;
}

export type LockfileStatus = "consistent" | "stale" | "missing" | "invalid";

export interface VerifyReport {
  format: 1;
  ok: boolean;
  /** Kit directory, relative to where verify ran. */
  kit: string;
  /** Spec path, relative to where verify ran. */
  spec: string;
  /** Short SHA-256 prefixes. Full hashes stay in artifact-manifest.json. */
  specSha256: { current: string; recorded?: string };
  record: "artifact-manifest.json" | "missing" | "invalid";
  /** Who generated the kit (from the record) and who is verifying it. */
  generator: { recorded?: GeneratorIdentity; running: string };
  /** The Lockstep action pin: committed in ci/lockstep.yml, and named by the record. */
  actionPin: { committed?: string; recorded?: string; trusted: boolean };
  inputs: VerifyInputs;
  lockfile: { status: LockfileStatus; detail: string };
  files: { expected: number; inSync: number; drifted: number };
  drift: DriftRow[];
  /** Shell commands that bring the kit back in sync, in order. */
  fix: string[];
  /** Things a passing run does not cover, such as a parent project that generates this kit. */
  notes?: string[];
}

export interface VerifyOptions {
  /** Absolute spec path. */
  spec: string;
  /** Absolute kit directory. */
  out: string;
  project?: ProjectConfig;
  graphqlName?: string;
  mcpMode?: McpMode;
  sanitizeIds?: boolean;
  /** Directory the report paths are relative to. Defaults to process.cwd(). */
  cwd?: string;
  /** The generate command that repairs this kit, as the user would type it. */
  generateCommand?: string;
}

const RECORD = "artifact-manifest.json";
const WORKFLOW = "ci/lockstep.yml";

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function short(hash: string | undefined): string | undefined {
  return hash?.slice(0, 12);
}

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

type Committed =
  | { kind: "file"; bytes: Buffer }
  | { kind: "absent" }
  | { kind: "unreadable"; reason: string };

/** Read one committed kit file without following symlinks out of the kit. */
function readCommitted(root: string, rel: string): Committed {
  let stat;
  try {
    stat = lstatSync(join(root, rel));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") {
      return { kind: "absent" };
    }
    throw error;
  }
  if (!stat.isFile()) {
    return { kind: "unreadable", reason: stat.isSymbolicLink() ? "is a symlink" : "is not a regular file" };
  }
  try {
    return { kind: "file", bytes: readRegularFileWithin(root, rel, `kit file ${rel}`) };
  } catch (error) {
    return { kind: "unreadable", reason: error instanceof Error ? error.message : String(error) };
  }
}

function parseSource(path: string, text: string, options: VerifyOptions): ApiIR {
  return isGraphqlSource(path)
    ? legacyApi(path, { text, ...(options.graphqlName ? { graphqlName: options.graphqlName } : {}) })
    : legacyApi(path, { text, ...projectLoadOptions(options.project) });
}

/** A lockstep.yaml above the kit whose generate.out is this kit. Then the
 * kit's own openapi.yaml is a copy, and the parent's spec is the real input. */
export function findParentProject(out: string): ProjectConfig | undefined {
  const kit = real(out);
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

/** Directories generation owns outright. A file there that generation did not
 * write ships in the npm or Python package, so it is drift, not user code. */
function ownedDirectories(expected: Record<string, string>): string[] {
  const dirs = new Set<string>();
  for (const path of Object.keys(expected)) {
    const match = /^(dist|src\/[^/]+)\//.exec(path);
    if (match?.[1]) dirs.add(match[1]);
  }
  return [...dirs].sort();
}

/** Interpreter caches appear when the kit runs locally and are never committed. */
const LOCAL_ONLY = new Set(["__pycache__", ".DS_Store"]);

function listFiles(root: string, rel: string): string[] {
  let entries;
  try {
    entries = readdirSync(join(root, rel), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (LOCAL_ONLY.has(entry.name)) continue;
    const path = `${rel}/${entry.name}`;
    // Never follow a symlinked directory out of the kit; list the link itself.
    if (entry.isDirectory() && !entry.isSymbolicLink()) out.push(...listFiles(root, path));
    else out.push(path);
  }
  return out;
}

function readRecord(out: string): { manifest?: ArtifactManifest; state: VerifyReport["record"] } {
  const committed = readCommitted(out, RECORD);
  if (committed.kind === "absent") return { state: "missing" };
  if (committed.kind !== "file") return { state: "invalid" };
  try {
    return { manifest: parseArtifactManifest(JSON.parse(committed.bytes.toString("utf8"))), state: RECORD };
  } catch {
    return { state: "invalid" };
  }
}

function readLock(out: string): { lockfile?: LockV2 | LockfileV1; status: LockfileStatus; detail: string } {
  const committed = readCommitted(out, LOCKFILE_NAME);
  if (committed.kind === "absent") return { status: "missing", detail: `${LOCKFILE_NAME} is not committed` };
  if (committed.kind !== "file") return { status: "invalid", detail: `${LOCKFILE_NAME} ${committed.reason}` };
  try {
    const found = lockOfText(committed.bytes.toString("utf8"));
    return { lockfile: found.lock ?? found.v1, status: "consistent", detail: "" };
  } catch (error) {
    return { status: "invalid", detail: `${LOCKFILE_NAME} does not parse: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function inputState(
  rel: string,
  committed: Committed,
  recorded: Map<string, string> | undefined,
): InputState {
  if (!recorded) return "unrecorded";
  const hash = recorded.get(rel);
  if (!hash) return "unrecorded";
  if (committed.kind !== "file") return "changed";
  return sha256(committed.bytes) === hash ? "unchanged" : "changed";
}

const CAUSE_TEXT: Record<DriftCause, string> = {
  spec: "spec changed since generation",
  project: "lockstep.yaml changed since generation",
  lockfile: "lockstep.lock changed since generation",
  "action-pin": "Lockstep action pin in ci/lockstep.yml changed since generation; lockstep generate records it",
  "untrusted-action": "ci/lockstep.yml runs the Lockstep action from another repository; lockstep generate restores Lockstep's",
  generator: "same inputs, different output: another Lockstep version or settings outside the kit",
  "hand-edit": "edited after generation; regenerating overwrites the edit",
  "hand-added": "added by hand where generation owns every file; it would ship in the package",
  unknown: "no generation record to tell spec drift from a hand edit",
};

export function describeCause(cause: DriftCause): string {
  return CAUSE_TEXT[cause];
}

/**
 * The inputs verify regenerates the kit from: the ones generate resolves for it (resolveInputs' rules over the
 * kit folder). A lock that does not parse is reported as invalid, so it is not an input here.
 */
export function verifyInputs(options: VerifyOptions, specText = readFileSync(resolve(options.spec), "utf8")): GenerationInputs {
  const { lock: committedLock, ...withoutLock } = readKitSources(resolve(options.out));
  let lockValid = committedLock !== undefined;
  if (committedLock !== undefined) {
    try {
      lockOfText(committedLock);
    } catch {
      lockValid = false;
    }
  }
  return inputsOf(lockValid ? { ...withoutLock, lock: committedLock! } : withoutLock, {
    cwd: options.cwd ?? process.cwd(),
    project: options.project ?? null,
    specOverride: resolve(options.spec),
    specText,
    ...(options.mcpMode ? { mcpMode: options.mcpMode } : {}),
    sanitizeIds: options.sanitizeIds ?? true,
  });
}

/** Compare the committed kit with a fresh in-memory regeneration. */
export function verifyKit(options: VerifyOptions): VerifyReport {
  const cwd = options.cwd ?? process.cwd();
  const out = resolve(options.out);
  const specPath = resolve(options.spec);
  const specText = readFileSync(specPath, "utf8");
  const ir = parseSource(specPath, specText, options);
  const lock = readLock(out);
  const record = readRecord(out);
  const recorded = record.manifest ? new Map(record.manifest.files.map((entry) => [entry.path, entry.sha256])) : undefined;

  const committedPin = readCommittedLockstepActionPin(out);
  const recordedPin = record.manifest?.generator?.action;
  const expected = kitFiles(generateKit(graphOfView(ir), verifyInputs(options, specText), { view: ir }));
  const sourceName = isGraphqlSource(specPath) ? "schema.graphql" : "openapi.yaml";
  const normalizedSpec = specText.endsWith("\n") ? specText : `${specText}\n`;
  const currentSpecHash = sha256(normalizedSpec);
  const recordedSpecHash = recorded?.get(sourceName);

  // In a kit that is its own project (generate.out: .) lockstep.yaml is the
  // input the user edits, not output to compare. Elsewhere it is generated.
  const projectPath = options.project?.path ? resolve(options.project.path) : undefined;
  const projectInKit = projectPath === join(out, "lockstep.yaml");
  const inputs: VerifyInputs = {
    spec: !recordedSpecHash ? "unrecorded" : recordedSpecHash === currentSpecHash ? "unchanged" : "changed",
    project: projectInKit ? inputState("lockstep.yaml", readCommitted(out, "lockstep.yaml"), recorded) : "outside-kit",
    lockfile: inputState(LOCKFILE_NAME, readCommitted(out, LOCKFILE_NAME), recorded),
    actionPin: !recordedPin || !committedPin ? "unrecorded" : recordedPin === committedPin ? "unchanged" : "changed",
  };
  const untrustedPin = committedPin && !isTrustedLockstepActionPin(committedPin) ? committedPin : undefined;
  const movedCause: DriftCause = !recorded
    ? "unknown"
    : inputs.spec === "changed"
      ? "spec"
      : inputs.project === "changed"
        ? "project"
        : inputs.lockfile === "changed"
          ? "lockfile"
          : inputs.actionPin === "changed" && !untrustedPin
            ? "action-pin"
            : "generator";
  const regeneratedPin = parseLockstepActionPin(expected[WORKFLOW] ?? "");

  const drift: DriftRow[] = [];
  let inSync = 0;
  const skipped = new Set<string>(projectInKit ? ["lockstep.yaml"] : []);
  for (const path of Object.keys(expected).sort()) {
    if (skipped.has(path)) continue;
    const want = Buffer.from(expected[path] ?? "", "utf8");
    const committed = readCommitted(out, path);
    if (committed.kind === "absent") {
      drift.push({ path, state: "missing", cause: movedCause === "generator" ? "generator" : movedCause, detail: "generation writes this file; it is not committed" });
      continue;
    }
    if (committed.kind === "unreadable") {
      drift.push({ path, state: "unreadable", cause: "hand-edit", detail: committed.reason });
      continue;
    }
    if (committed.bytes.equals(want)) {
      if (path === WORKFLOW && inputs.actionPin === "changed") {
        // Regeneration keeps a pin to the Lockstep repository, so the file
        // matches; the record still names the pin it was generated with.
        drift.push({ path, state: "edited", cause: "action-pin", detail: `action pin changed from ${recordedPin} to ${committedPin} since generation` });
        continue;
      }
      inSync += 1;
      continue;
    }
    if (path === WORKFLOW && untrustedPin) {
      drift.push({
        path,
        state: "edited",
        cause: "untrusted-action",
        detail: `action pin ${untrustedPin} is not in ${LOCKSTEP_ACTION_REPOSITORY}; regeneration writes ${regeneratedPin ?? "the default pin"}`,
      });
      continue;
    }
    const recordedHash = recorded?.get(path);
    const editedAfterGeneration = recordedHash !== undefined && sha256(committed.bytes) !== recordedHash;
    const lineEndingsOnly = committed.bytes.toString("utf8").replace(/\r\n/g, "\n") === expected[path];
    if (editedAfterGeneration) {
      drift.push({
        path,
        state: "edited",
        cause: "hand-edit",
        detail: lineEndingsOnly
          ? "only line endings differ (git core.autocrlf?)"
          : `${committed.bytes.byteLength} bytes committed, ${want.byteLength} regenerated`,
      });
      continue;
    }
    drift.push({
      path,
      state: "stale",
      cause: movedCause,
      detail: `${committed.bytes.byteLength} bytes committed, ${want.byteLength} regenerated`,
    });
  }
  if (recorded) {
    for (const path of [...recorded.keys()].sort()) {
      if (path in expected || skipped.has(path)) continue;
      const committed = readCommitted(out, path);
      if (committed.kind === "absent") continue;
      drift.push({ path, state: "orphaned", cause: movedCause, detail: "an earlier generation wrote it; generation no longer does" });
    }
  }
  // A file an earlier Lockstep release wrote and no release writes now (the CLI and MCP modules PR 7 replaced, an
  // old IR) is orphaned whether or not the record still names it: a regeneration rewrites the record without it.
  const reported = new Set(drift.map((row) => row.path));
  for (const path of retiredKitFilesIn(out)) {
    if (path in expected || reported.has(path)) continue;
    drift.push({ path, state: "orphaned", cause: "generator", detail: "an earlier Lockstep release wrote it; no release writes it now" });
  }

  for (const dir of ownedDirectories(expected)) {
    for (const path of listFiles(out, dir)) {
      if (path in expected || recorded?.has(path) || isRetiredKitFile(path)) continue;
      drift.push({ path, state: "untracked", cause: "hand-added", detail: "generation never wrote it; it would ship in the package" });
    }
  }

  const lockText = expected[LOCKFILE_NAME];
  const lockRow = drift.find((row) => row.path === LOCKFILE_NAME);
  const lockfile: VerifyReport["lockfile"] = lock.status === "invalid"
    ? { status: "invalid", detail: lock.detail }
    : lock.status === "missing"
      ? { status: "missing", detail: lock.detail }
      : lockRow
        ? { status: "stale", detail: `regeneration rewrites ${LOCKFILE_NAME} (${lockRow.state}, ${describeCause(lockRow.cause)})` }
        : { status: "consistent", detail: lockText ? `${LOCKFILE_NAME} matches regeneration` : "" };

  const notes: string[] = [];
  if (projectInKit) {
    const parent = findParentProject(out);
    if (parent?.spec && real(resolve(parent.spec)) !== real(specPath)) {
      notes.push(
        `${display(cwd, parent.path)} generates this kit from ${display(cwd, parent.spec)}; this run compared the kit with its own copy, ${display(cwd, specPath)}. ` +
        `Run lockstep verify in ${display(cwd, dirname(parent.path))} to gate the real spec.`,
      );
    }
  }
  const expectedCount = Object.keys(expected).filter((path) => !skipped.has(path)).length;
  const kitDisplay = display(cwd, out);
  const fix = fixCommands(drift, kitDisplay, lockfile.status, options.generateCommand ?? "lockstep generate");
  const ok = drift.length === 0 && lockfile.status !== "invalid" && lockfile.status !== "missing" && record.state === RECORD;
  return {
    format: 1,
    ok,
    kit: kitDisplay,
    spec: display(cwd, specPath),
    specSha256: { current: short(currentSpecHash) ?? "", ...(recordedSpecHash ? { recorded: short(recordedSpecHash) } : {}) },
    record: record.state,
    generator: { ...(record.manifest?.generator ? { recorded: record.manifest.generator } : {}), running: lockstepVersion() },
    actionPin: {
      ...(committedPin ? { committed: committedPin } : {}),
      ...(recordedPin ? { recorded: recordedPin } : {}),
      trusted: !untrustedPin,
    },
    inputs,
    lockfile,
    files: { expected: expectedCount, inSync, drifted: drift.length },
    drift,
    fix: ok ? [] : fix.length ? fix : [options.generateCommand ?? "lockstep generate"],
    ...(notes.length ? { notes } : {}),
  };
}

function quote(path: string): string {
  return /^[A-Za-z0-9._/@+-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
}

function fixCommands(drift: DriftRow[], kit: string, lockStatus: LockfileStatus, generate: string): string[] {
  const commands: string[] = [];
  const orphaned = drift.filter((row) => row.state === "orphaned" || row.state === "untracked");
  if (lockStatus === "invalid") commands.push(`git checkout -- ${quote(kit === "." ? LOCKFILE_NAME : `${kit}/${LOCKFILE_NAME}`)}  # or delete it to re-derive names`);
  if (drift.some((row) => row.state !== "orphaned" && row.state !== "untracked") || lockStatus === "missing") commands.push(generate);
  if (orphaned.length) {
    commands.push(`git rm ${orphaned.map((row) => quote(kit === "." ? row.path : `${kit}/${row.path}`)).join(" ")}`);
  }
  return commands;
}

export function verifyExitCode(report: Pick<VerifyReport, "ok">): 0 | 1 {
  return report.ok ? 0 : 1;
}

function inputLine(label: string, state: InputState, changedText: string): string | undefined {
  if (state === "changed") return `  ${label.padEnd(9)} ${changedText}`;
  if (state === "unrecorded") return `  ${label.padEnd(9)} not in the generation record`;
  return undefined;
}

/** Terminal output: a header, the inputs that moved, one row per drifted file, then the fix. */
export function formatVerify(report: VerifyReport): string {
  const lines: string[] = [];
  if (report.ok) {
    lines.push(`verify: kit ${report.kit} matches ${report.spec} (${report.files.inSync} files, ${LOCKFILE_NAME} ${report.lockfile.status})`);
    for (const note of report.notes ?? []) lines.push(`note: ${note}`);
    return `${lines.join("\n")}\n`;
  }
  for (const note of report.notes ?? []) lines.push(`note: ${note}`);
  const headline = report.drift.length
    ? `${report.files.drifted} of ${report.files.expected} files drifted`
    : "the kit cannot be verified";
  lines.push(`verify: kit ${report.kit} is out of sync with ${report.spec}: ${headline}`);
  const specChanged = report.specSha256.recorded
    ? `${report.spec} changed since generation (${report.specSha256.recorded} -> ${report.specSha256.current})`
    : `${report.spec} changed since generation`;
  for (const line of [
    inputLine("spec", report.inputs.spec, specChanged),
    inputLine("project", report.inputs.project, "lockstep.yaml changed since generation"),
    inputLine("lockfile", report.inputs.lockfile, `${LOCKFILE_NAME} changed since generation`),
    report.inputs.actionPin === "changed" ? `  ${"action".padEnd(9)} pin changed since generation (${report.actionPin.recorded} -> ${report.actionPin.committed})` : undefined,
  ]) if (line) lines.push(line);
  if (!report.actionPin.trusted) {
    lines.push(`  ${"action".padEnd(9)} ${report.actionPin.committed} is not the Lockstep action (${LOCKSTEP_ACTION_REPOSITORY}); its nightly job would hold LOCKSTEP_TOKEN`);
  }
  const generatorLine = generatorText(report);
  if (generatorLine) lines.push(`  ${"generator".padEnd(9)} ${generatorLine}`);
  if (report.record !== RECORD) {
    lines.push(`  record    ${RECORD} is ${report.record}; hand edits cannot be told from spec drift`);
  }
  if (report.lockfile.status !== "consistent") lines.push(`  lock      ${report.lockfile.status}: ${report.lockfile.detail}`);
  if (report.drift.length) {
    lines.push("");
    const width = Math.min(48, Math.max(4, ...report.drift.map((row) => row.path.length)));
    lines.push(`  ${"FILE".padEnd(width)}  ${"STATE".padEnd(10)}  CAUSE`);
    for (const row of report.drift) {
      lines.push(`  ${row.path.padEnd(width)}  ${row.state.padEnd(10)}  ${describeCause(row.cause)}`);
    }
  }
  const edited = report.drift.filter((row) => row.state === "edited" && row.cause === "hand-edit");
  if (edited.length) {
    lines.push("");
    lines.push(`  ${edited.length} file${edited.length === 1 ? " was" : "s were"} edited by hand. Move the change into the spec or lockstep.yaml (naming, overlay) first: regenerating overwrites it.`);
  }
  if (report.drift.some((row) => row.cause === "generator")) {
    lines.push("");
    if (report.generator.recorded && report.generator.recorded.version === report.generator.running) {
      lines.push("  The spec and committed bytes match the generation record, and the record names this Lockstep version. Either the kit came from a build of Lockstep at another commit (pin ci/lockstep.yml to that commit), or the files and artifact-manifest.json were edited together. Regenerate with this Lockstep to be sure.");
    } else {
      lines.push("  The spec and committed bytes match the generation record, so the kit came from another Lockstep version or other settings. Pin CI to the Lockstep that generated the kit, or regenerate with this one.");
    }
  }
  lines.push("");
  lines.push("fix:");
  for (const command of report.fix) lines.push(`  ${command}`);
  return `${lines.join("\n")}\n`;
}

/** "generated by A, verified by B", when the record names who generated the kit. */
function generatorText(report: Pick<VerifyReport, "generator" | "drift">): string | undefined {
  const recorded = report.generator.recorded;
  if (!recorded) {
    return report.drift.some((row) => row.cause === "generator")
      ? `${RECORD} does not name the Lockstep that generated the kit; verified by Lockstep ${report.generator.running}`
      : undefined;
  }
  return `generated by ${describeGenerator(recorded)}, verified by Lockstep ${report.generator.running}`;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

/** Markdown for a GitHub job summary or a PR comment body. */
export function formatVerifyMarkdown(report: VerifyReport): string {
  const lines: string[] = [];
  if (report.ok) {
    lines.push(`### Lockstep verify: in sync`, "", `Kit \`${report.kit}\` matches \`${report.spec}\` byte for byte (${report.files.inSync} files, \`${LOCKFILE_NAME}\` ${report.lockfile.status}).`, "");
    for (const note of report.notes ?? []) lines.push(`> Note: ${cell(note)}`, "");
    return `${lines.join("\n")}\n`;
  }
  lines.push(`### Lockstep verify: ${report.files.drifted} of ${report.files.expected} files drifted`, "");
  lines.push(`Kit \`${report.kit}\` is out of sync with \`${report.spec}\`.`, "");
  const moved = (Object.entries(report.inputs) as Array<[keyof VerifyInputs, InputState]>)
    .filter(([, state]) => state === "changed")
    .map(([name]) => name);
  if (moved.length) lines.push(`Inputs changed since generation: ${moved.join(", ")}.`, "");
  const generatorLine = generatorText(report);
  if (generatorLine) lines.push(`${generatorLine[0]!.toUpperCase()}${generatorLine.slice(1)}.`, "");
  if (!report.actionPin.trusted) lines.push(`**\`ci/lockstep.yml\` runs \`${report.actionPin.committed}\`, which is not the Lockstep action (\`${LOCKSTEP_ACTION_REPOSITORY}\`).**`, "");
  if (report.lockfile.status !== "consistent") lines.push(`\`${LOCKFILE_NAME}\`: ${report.lockfile.status}. ${cell(report.lockfile.detail)}`, "");
  if (report.drift.length) {
    lines.push("| File | State | Cause |", "| --- | --- | --- |");
    for (const row of report.drift) lines.push(`| \`${cell(row.path)}\` | ${row.state} | ${cell(describeCause(row.cause))} |`);
    lines.push("");
  }
  lines.push("Fix:", "", "```sh", ...report.fix, "```", "");
  return `${lines.join("\n")}\n`;
}
