import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { generateSurfaces, type GenerateOptions, type McpMode } from "./generate.js";
import { isGraphqlSource, parseGraphql } from "./graphql.js";
import type { ApiIR } from "./ir.js";
import { LOCKFILE_NAME, parseLockfile, type Lockfile } from "./lockfile.js";
import { parseOpenApi } from "./parse.js";
import type { ProjectConfig } from "./project.js";
import { parseArtifactManifest, type ArtifactManifest } from "./release-artifacts.js";
import { readRegularFileWithin } from "./safe-write.js";
import { readLockstepActionPin } from "./ci-workflow.js";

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
  /** No recorded input moved: a different Lockstep version, or settings outside the kit. */
  | "generator"
  /** The committed bytes differ from the generation record: someone edited the file. */
  | "hand-edit"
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
  | "unreadable";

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
  inputs: VerifyInputs;
  lockfile: { status: LockfileStatus; detail: string };
  files: { expected: number; inSync: number; drifted: number };
  drift: DriftRow[];
  /** Shell commands that bring the kit back in sync, in order. */
  fix: string[];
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
    ? parseGraphql(path, text, options.graphqlName ? { name: options.graphqlName } : undefined)
    : parseOpenApi(path, text, options.project?.overlay, options.project?.webhookSignature);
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

function readLock(out: string): { lockfile?: Lockfile; status: LockfileStatus; detail: string } {
  const committed = readCommitted(out, LOCKFILE_NAME);
  if (committed.kind === "absent") return { status: "missing", detail: `${LOCKFILE_NAME} is not committed` };
  if (committed.kind !== "file") return { status: "invalid", detail: `${LOCKFILE_NAME} ${committed.reason}` };
  try {
    return { lockfile: parseLockfile(JSON.parse(committed.bytes.toString("utf8"))), status: "consistent", detail: "" };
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
  generator: "same inputs, different output: another Lockstep version or settings outside the kit",
  "hand-edit": "edited after generation; regenerating overwrites the edit",
  unknown: "no generation record to tell spec drift from a hand edit",
};

export function describeCause(cause: DriftCause): string {
  return CAUSE_TEXT[cause];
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

  const generateOptions: GenerateOptions = {
    publish: options.project?.publish,
    sanitizeIds: options.sanitizeIds ?? true,
    pythonFloor: options.project?.pythonFloor,
    specText,
    naming: options.project?.naming,
    style: options.project?.style,
    lockfile: lock.lockfile,
    mcpMode: options.mcpMode ?? options.project?.mcpMode ?? "code",
    lockstepAction: readLockstepActionPin(out),
  };
  const expected = generateSurfaces(ir, generateOptions).files;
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
  };
  const movedCause: DriftCause = !recorded
    ? "unknown"
    : inputs.spec === "changed"
      ? "spec"
      : inputs.project === "changed"
        ? "project"
        : inputs.lockfile === "changed"
          ? "lockfile"
          : "generator";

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
      inSync += 1;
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

  const lockText = expected[LOCKFILE_NAME];
  const lockRow = drift.find((row) => row.path === LOCKFILE_NAME);
  const lockfile: VerifyReport["lockfile"] = lock.status === "invalid"
    ? { status: "invalid", detail: lock.detail }
    : lock.status === "missing"
      ? { status: "missing", detail: lock.detail }
      : lockRow
        ? { status: "stale", detail: `regeneration rewrites ${LOCKFILE_NAME} (${lockRow.state}, ${describeCause(lockRow.cause)})` }
        : { status: "consistent", detail: lockText ? `${LOCKFILE_NAME} matches regeneration` : "" };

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
    inputs,
    lockfile,
    files: { expected: expectedCount, inSync, drifted: drift.length },
    drift,
    fix: ok ? [] : fix.length ? fix : [options.generateCommand ?? "lockstep generate"],
  };
}

function quote(path: string): string {
  return /^[A-Za-z0-9._/@+-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
}

function fixCommands(drift: DriftRow[], kit: string, lockStatus: LockfileStatus, generate: string): string[] {
  const commands: string[] = [];
  const orphaned = drift.filter((row) => row.state === "orphaned");
  if (lockStatus === "invalid") commands.push(`git checkout -- ${quote(kit === "." ? LOCKFILE_NAME : `${kit}/${LOCKFILE_NAME}`)}  # or delete it to re-derive names`);
  if (drift.some((row) => row.state !== "orphaned") || lockStatus === "missing") commands.push(generate);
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
    return `${lines.join("\n")}\n`;
  }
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
  ]) if (line) lines.push(line);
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
  const edited = report.drift.filter((row) => row.state === "edited");
  if (edited.length) {
    lines.push("");
    lines.push(`  ${edited.length} file${edited.length === 1 ? " was" : "s were"} edited by hand. Move the change into the spec or lockstep.yaml (naming, overlay) first: regenerating overwrites it.`);
  }
  if (report.drift.some((row) => row.cause === "generator")) {
    lines.push("");
    lines.push("  The spec and committed bytes match the generation record, so the kit came from another Lockstep version or other settings. Pin CI to the Lockstep that generated the kit, or regenerate with this one.");
  }
  lines.push("");
  lines.push("fix:");
  for (const command of report.fix) lines.push(`  ${command}`);
  return `${lines.join("\n")}\n`;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

/** Markdown for a GitHub job summary or a PR comment body. */
export function formatVerifyMarkdown(report: VerifyReport): string {
  const lines: string[] = [];
  if (report.ok) {
    lines.push(`### Lockstep verify: in sync`, "", `Kit \`${report.kit}\` matches \`${report.spec}\` byte for byte (${report.files.inSync} files, \`${LOCKFILE_NAME}\` ${report.lockfile.status}).`, "");
    return `${lines.join("\n")}\n`;
  }
  lines.push(`### Lockstep verify: ${report.files.drifted} of ${report.files.expected} files drifted`, "");
  lines.push(`Kit \`${report.kit}\` is out of sync with \`${report.spec}\`.`, "");
  const moved = (Object.entries(report.inputs) as Array<[keyof VerifyInputs, InputState]>)
    .filter(([, state]) => state === "changed")
    .map(([name]) => name);
  if (moved.length) lines.push(`Inputs changed since generation: ${moved.join(", ")}.`, "");
  if (report.lockfile.status !== "consistent") lines.push(`\`${LOCKFILE_NAME}\`: ${report.lockfile.status}. ${cell(report.lockfile.detail)}`, "");
  if (report.drift.length) {
    lines.push("| File | State | Cause |", "| --- | --- | --- |");
    for (const row of report.drift) lines.push(`| \`${cell(row.path)}\` | ${row.state} | ${cell(describeCause(row.cause))} |`);
    lines.push("");
  }
  lines.push("Fix:", "", "```sh", ...report.fix, "```", "");
  return `${lines.join("\n")}\n`;
}
