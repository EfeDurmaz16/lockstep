// The command registry: one table row per command (src/commands/index.ts), each loading its
// module only when it runs. dispatch() keeps the order and behavior of the old if-chain in cli.ts.
// Only --version runs on the static imports below; help, flags, the project file and the spec
// shortcut load when a path needs them (architecture/AR-06 counts the modules --version loads).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "../package-root.js";
import type { TsChecks } from "../emit/ts-check.js";
import type { RuntimeContext } from "../runtime/context.js";
import { COMMANDS } from "./index.js";

export type CommandGroup = "provider" | "no-spec" | "integrator" | "also" | "infra" | "demo";

export interface FlagSpec {
  name: `--${string}`;
  kind: "boolean" | "value";
  summary?: string;
}

export interface CommandContext {
  /** The name as typed (an alias stays an alias). */
  command: string;
  /** Everything after the command. */
  argv: string[];
  stdout: NodeJS.WriteStream;
  stderr: NodeJS.WriteStream;
  /** The environment view, credentials, network, child processes and workspace, built once at the CLI entry. */
  runtime: RuntimeContext;
  /** generate's checker processes when the CLI entry started them (src/emit/ts-check-entry.ts), or why it could not. */
  tsChecks?: TsChecks | string;
}

export interface CommandModule {
  run(ctx: CommandContext): Promise<number | void>;
}

export interface Command {
  name: string;
  aliases?: readonly string[];
  group: CommandGroup;
  /** One line. */
  summary: string;
  /**
   * "legacy-global": accept the shared flag sets in flags.ts (today's behavior). "own": the command parses and
   * checks its own flags (docs-check). A list: accept only these plus --help.
   */
  flags: "legacy-global" | "own" | readonly FlagSpec[];
  /** record: arguments after "--" belong to the customer's command and are not checked. */
  rawAfterDoubleDash?: boolean;
  /** The command reads a source with the reader's worker: the CLI entry starts that worker before anything else loads. */
  readsSource?: boolean;
  /** The command runs the TypeScript gate's checker processes: the CLI entry starts them before the runtime loads. */
  startsTypecheck?: boolean;
  /** Left out of help --all. */
  hidden?: boolean;
  load: () => Promise<CommandModule>;
}

export function findCommand(name: string, table: readonly Command[] = COMMANDS): Command | undefined {
  return table.find((command) => command.name === name || command.aliases?.includes(name));
}

/** `lockstep <version>` from the package.json next to dist/src (or src). */
export function lockstepVersion(): string {
  const pkg = JSON.parse(readFileSync(join(packageRoot(), "package.json"), "utf8")) as { version?: string };
  return pkg.version ?? "0.0.0";
}

/**
 * The help a command gets when help.ts has no page for it: its usage line from the table row, so a
 * command that exists is never reported as unknown (publish, artifact-proof, stats, ingest and the
 * corpus-* commands had no page and printed "unknown command").
 */
export function commandUsage(entry: Command): string {
  const flags = Array.isArray(entry.flags) ? entry.flags.map((flag) => `  ${flag.name}${flag.kind === "value" ? " <value>" : ""}${flag.summary ? `  ${flag.summary}` : ""}`) : [];
  const aliases = entry.aliases?.length ? ` (also ${entry.aliases.join(", ")})` : "";
  return [`lockstep ${entry.name}${aliases}`, `  ${entry.summary}`, ...(flags.length ? ["", "Flags:", ...flags] : []), "", "Run lockstep help --all for every command.", ""].join("\n");
}

function context(command: string, argv: string[], runtime: RuntimeContext, options: DispatchOptions = {}): CommandContext {
  return { command, argv, stdout: process.stdout, stderr: process.stderr, runtime, ...(options.tsChecks !== undefined ? { tsChecks: options.tsChecks } : {}) };
}

export interface DispatchOptions {
  runtime?: RuntimeContext;
  /** Checker processes the CLI entry started for generate; handed to the command it dispatches. */
  tsChecks?: TsChecks | string;
}

/** The context handed in, or one built from the process when a library caller or a test calls dispatch directly. */
async function runtimeFor(options: { runtime?: RuntimeContext }): Promise<RuntimeContext> {
  if (options.runtime) return options.runtime;
  const { defaultRuntime } = await import("../runtime/bootstrap.js");
  return defaultRuntime();
}

/** The exit code of a finished command: what it returned, else what it set on process.exitCode. */
function exitOf(returned: number | void): number {
  if (typeof returned === "number") return returned;
  return typeof process.exitCode === "number" ? process.exitCode : 0;
}

/** Returns the exit code. Never calls process.exit itself except through a command that already did. Without
 *  `options.runtime` the command gets a context built from the process (src/cli.ts always passes one). */
export async function dispatch(argv: readonly string[], options: DispatchOptions = {}): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "--version" || command === "-V") {
    process.stdout.write(`lockstep ${lockstepVersion()}\n`);
    return 0;
  }
  const { formatHelp, hasHelpTopic, wantsHelp } = await import("../help.js");
  if (!command) {
    const [{ findProject }, { printProjectHint }] = await Promise.all([import("../project.js"), import("./shared.js")]);
    process.stdout.write(formatHelp());
    printProjectHint(findProject(process.cwd()));
    return 0;
  }
  const args = [...rest];
  const allHelp = args.includes("--all") || command === "--all";
  if (command === "help" || command === "--help" || command === "-h") {
    const topic = args.find((value) => value !== "--all" && value !== "--help" && value !== "-h");
    const row = topic && !hasHelpTopic(topic) ? findCommand(topic) : undefined;
    process.stdout.write(row ? commandUsage(row) : formatHelp(topic, allHelp));
    return 0;
  }
  if (wantsHelp(args)) {
    // `lockstep <unknown> --help` is still an unknown command: name it on stderr and exit 2.
    const row = findCommand(command);
    if (!hasHelpTopic(command) && !row) {
      process.stderr.write(formatHelp(command));
      return 2;
    }
    process.stdout.write(hasHelpTopic(command) ? formatHelp(command) : commandUsage(row!));
    return 0;
  }
  const { rejectFlagsOutside, rejectUnknownFlags, usage } = await import("./flags.js");
  const entry = findCommand(command);
  if (entry?.flags === "own") return exitOf(await (await entry.load()).run(context(command, args, await runtimeFor(options), options)));
  if (entry?.rawAfterDoubleDash) {
    // record runs the customer's test command after "--"; its flags are not ours to check.
    const split = args.indexOf("--");
    rejectUnknownFlags(command, split === -1 ? args : args.slice(0, split));
    return exitOf(await (await entry.load()).run(context(command, args, await runtimeFor(options), options)));
  }
  if (entry && Array.isArray(entry.flags)) rejectFlagsOutside(command, args, entry.flags);
  else rejectUnknownFlags(command, args);
  // spec-load.ts, not shared.ts: shared.ts also holds what generation needs, and most commands generate nothing.
  const { fetchRemoteDocsFor, looksLikeSpec, prefetchSpecs } = await import("./spec-load.js");
  await prefetchSpecs(command, args);
  if (args.includes("--fetch-refs")) await fetchRemoteDocsFor(args);
  if (entry) return exitOf(await (await entry.load()).run(context(command, args, await runtimeFor(options), options)));
  if (looksLikeSpec(command)) {
    const { runSpec } = await import("./shared.js");
    return exitOf(await runSpec(command, await runtimeFor(options)));
  }
  process.stderr.write(`unknown command ${command}\n\n`);
  return usage();
}
