/**
 * One run of the kit CLI: its input and output, the session a command runs in, and what every command shares to
 * write output, report a failure, read stdin, resolve the target and state consent.
 *
 * Runs inside the customer's process: no import from the rest of src.
 */
import { readFileSync } from "node:fs";
import { configDirOf, resolveTarget, type ProjectSettings, type ResolvedTarget } from "../core/credentials.js";
import { FailureError, makeFailure } from "../core/errors.js";
import type { Failure, Warning } from "../core/result.js";
import type { IdentityRow, OperationRow, TableSource } from "../core/row.js";
import type { Consent } from "../core/safety.js";
import type { SdkBridge } from "../core/sdk-bridge.js";
import type { WarningLog } from "../core/warnings.js";
import { readProjectConfig } from "./context.js";
import type { GlobalFlags } from "./parse.js";
import { renderFailure, renderWarning } from "./render.js";
import type { CommandSource, GroupNode } from "./tree.js";

type Writable = NodeJS.WritableStream & { isTTY?: boolean };
export interface CliIo {
  argv: string[];
  env: Record<string, string | undefined>;
  stdin: NodeJS.ReadStream;
  stdout: Writable;
  stderr: Writable;
  cwd: string;
  /** The whole of stdin as text; default: read file descriptor 0. */
  readStdin?(): string;
  /** Whose signals to trap; default: process. */
  proc?: Pick<NodeJS.Process, "on" | "off" | "exit">;
  now?(): number;
}
export interface CliDeps {
  table: TableSource;
  /** Handed to invoke(), the only caller of it. */
  sdk: SdkBridge;
  /** The tree and the old spellings; default: from the table's rows. */
  commands?: CommandSource;
  newId?(): string;
  warnings?: WarningLog;
}

export const DEFAULT_TIMEOUT_MS = 60_000;

export interface Session {
  io: CliIo;
  deps: CliDeps;
  identity: IdentityRow;
  bin: string;
  agent: string | undefined;
  stdoutIsTty: boolean;
  root: GroupNode;
  commands: CommandSource;
  now: number;
}

export const out = (s: Session, text: string): void => {
  if (text) s.io.stdout.write(text);
};
export const err = (s: Session, text: string): void => {
  if (text) s.io.stderr.write(text);
};

/** The table with the CLI's user agent: <bin>-cli/<version> node/<v>, and agent/<name> under an agent. */
export function withUserAgent(table: TableSource, agent: string | undefined): TableSource {
  const ua = `${table.identity.userAgent.cli} node/${process.versions.node}${agent ? ` agent/${agent}` : ""}`;
  const identity: IdentityRow = { ...table.identity, userAgent: { ...table.identity.userAgent, cli: ua } };
  return {
    identity,
    context: table.context,
    groups: table.groups,
    operation: (key) => table.operation(key),
    byCliPath: (path) => table.byCliPath(path),
    byTool: (name) => table.byTool(name),
    type: (id) => table.type(id),
    all: () => table.all(),
  };
}

export function jsonMode(s: Session, globals: Pick<GlobalFlags, "json" | "jsonl" | "raw">): boolean {
  return globals.json || globals.jsonl || globals.raw || s.agent !== undefined;
}

/** Errors are one JSON line when the output is JSON, under an agent, or when stderr is not a terminal (a program reads it). */
export function errorsAsJson(s: Session, globals: Pick<GlobalFlags, "json" | "jsonl" | "raw">): boolean {
  return jsonMode(s, globals) || !s.io.stderr.isTTY;
}

/**
 * A failure on stderr. Under JSON the warnings ride inside the one error line, so a script reads exactly one line;
 * as text they come first, one line each. `subject` names the arguments a not-found was about.
 */
export async function fail(s: Session, failure: Failure, globals: Pick<GlobalFlags, "json" | "jsonl" | "raw" | "debug" | "quiet">, row?: OperationRow, extra: { warnings?: readonly Warning[]; subject?: string } = {}): Promise<number> {
  const json = errorsAsJson(s, globals);
  const warnings = (extra.warnings ?? []).filter((warning) => !globals.quiet || warning.kind === "alias");
  if (!json) for (const warning of warnings) err(s, renderWarning(warning, false));
  const shown = await renderFailure(failure, json, { bin: s.bin, table: s.deps.table, ...(row ? { row } : {}), debug: globals.debug, ...(json && warnings.length ? { warnings } : {}), ...(extra.subject ? { subject: extra.subject } : {}) });
  err(s, shown.stderr);
  return shown.exit;
}

export function failureOf(error: unknown): Failure {
  if (error instanceof FailureError) return error.failure;
  return makeFailure("internal", `internal error in the CLI: ${error instanceof Error ? error.message : String(error)}`);
}

/** The words of a command path as one usage failure with up to three suggestions. */
export function unknownCommand(s: Session, at: readonly string[], word: string, suggestions: readonly string[][]): Failure {
  const where = at.length ? `${s.bin} ${at.join(" ")}` : s.bin;
  const near = suggestions.map((path) => `${s.bin} ${path.join(" ")}`);
  return makeFailure("usage", `unknown command ${JSON.stringify(word.slice(0, 60))} for ${where}${near.length ? `; did you mean ${near.join(", ")}?` : "."} Nothing was sent.`, {
    next: [...near.map((text) => ({ text })), { text: `${where} --help` }],
  });
}

export function readStdinText(s: Session): string {
  return s.io.readStdin ? s.io.readStdin() : readFileSync(0, "utf8");
}

/** The project's settings file (.<bin>/config.json, walking up from the working directory), when there is one. */
export function projectOf(s: Session): ProjectSettings | undefined {
  return readProjectConfig(s.io.cwd, s.bin);
}

/** The profile a command uses: --profile, then the profile variable, then the project file, then "default". */
export function profileNameOf(s: Session, globals: Pick<GlobalFlags, "profile">): string {
  return globals.profile ?? s.io.env[s.identity.cliEnv.profile] ?? projectOf(s)?.profile ?? "default";
}

/** `noProfile`: the target without any stored profile (auth login, which may be creating the profile it names). */
export async function targetOf(s: Session, globals: GlobalFlags, options: { noProfile?: boolean } = {}): Promise<ResolvedTarget> {
  const project = projectOf(s);
  const stdinToken = globals.tokenStdin ? readStdinText(s).split(/\r?\n/)[0] ?? "" : undefined;
  const projectLayer = project && options.noProfile ? { file: project.file, ...(project.baseUrl !== undefined ? { baseUrl: project.baseUrl } : {}) } : project;
  return resolveTarget(s.identity, {
    flags: { ...(globals.baseUrl !== undefined ? { baseUrl: globals.baseUrl } : {}), ...(globals.profile !== undefined && !options.noProfile ? { profile: globals.profile } : {}) },
    env: options.noProfile ? { ...s.io.env, [s.identity.cliEnv.profile]: undefined } : s.io.env,
    ...(stdinToken !== undefined ? { stdinToken } : {}),
    configDir: configDirOf(s.identity, s.io.env),
    ...(projectLayer ? { project: projectLayer } : {}),
  });
}

export function consentOf(globals: GlobalFlags, interactive: boolean, typed?: string): Consent {
  const text = typed ?? globals.confirmText;
  return { surface: "cli", yes: globals.yes, ...(text !== undefined ? { typed: text } : {}), readOnly: false, preApproved: () => false, interactive };
}
