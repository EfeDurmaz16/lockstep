// The command registry: one table row per command (src/commands/index.ts), each loading its
// module only when it runs. dispatch() keeps the order and behavior of the old if-chain in cli.ts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatHelp, wantsHelp } from "../help.js";
import { findProject, packageRoot } from "../project.js";
import { rejectFlagsOutside, rejectUnknownFlags, usage } from "./flags.js";
import { COMMANDS } from "./index.js";
import { fetchRemoteDocsFor, looksLikeSpec, prefetchSpecs, printProjectHint, runSpec } from "./shared.js";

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

function context(command: string, argv: string[]): CommandContext {
  return { command, argv, stdout: process.stdout, stderr: process.stderr };
}

/** The exit code of a finished command: what it returned, else what it set on process.exitCode. */
function exitOf(returned: number | void): number {
  if (typeof returned === "number") return returned;
  return typeof process.exitCode === "number" ? process.exitCode : 0;
}

/** Returns the exit code. Never calls process.exit itself except through a command that already did. */
export async function dispatch(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command) {
    process.stdout.write(formatHelp());
    printProjectHint(findProject(process.cwd()));
    return 0;
  }
  const args = [...rest];
  const allHelp = args.includes("--all") || command === "--all";
  if (command === "help" || command === "--help" || command === "-h") {
    const topic = args.find((value) => value !== "--all" && value !== "--help" && value !== "-h");
    process.stdout.write(formatHelp(topic, allHelp));
    return 0;
  }
  if (command === "--version" || command === "-V") {
    process.stdout.write(`lockstep ${lockstepVersion()}\n`);
    return 0;
  }
  if (wantsHelp(args)) {
    process.stdout.write(formatHelp(command));
    return 0;
  }
  const entry = findCommand(command);
  if (entry?.flags === "own") return exitOf(await (await entry.load()).run(context(command, args)));
  if (entry?.rawAfterDoubleDash) {
    // record runs the customer's test command after "--"; its flags are not ours to check.
    const split = args.indexOf("--");
    rejectUnknownFlags(command, split === -1 ? args : args.slice(0, split));
    return exitOf(await (await entry.load()).run(context(command, args)));
  }
  if (entry && Array.isArray(entry.flags)) rejectFlagsOutside(command, args, entry.flags);
  else rejectUnknownFlags(command, args);
  await prefetchSpecs(command, args);
  if (args.includes("--fetch-refs")) await fetchRemoteDocsFor(args);
  if (entry) return exitOf(await (await entry.load()).run(context(command, args)));
  if (looksLikeSpec(command)) {
    await runSpec(command);
    return exitOf(undefined);
  }
  process.stderr.write(`unknown command ${command}\n\n`);
  usage();
}
