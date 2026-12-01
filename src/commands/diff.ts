// `lockstep diff <base> <head>` (design-pr8 2.13, 3.2): the ChangeSet of a spec change, printed by the terminal
// renderer, or as JSON with --json. The helpers below are shared by regenerate, bump and pr-check: argv is read
// against the command row's own FlagSpec list (so `--engine native a.yaml b.yaml` never reads "native" as a spec
// path), output is written through one awaited write, and a command returns its exit code instead of exiting.
//
// Exit codes: 0 nothing failing; 1 a breaking change with --fail-on-predicted, or a probe that failed with
// --observe; 2 the run could not judge (a bad argument, the engine refused or crashed); 3 the run would have
// passed but rests on the native fallback with reduced wire coverage (pass --engine native to choose it).
import { buildChangeSet, changeSetJson, loadedSpec, type ChangeInput, type RemoteDocs } from "../change/changeset.js";
import type { ChangeSet, ReleasePolicy, SurfaceTarget } from "../change/model.js";
import type { ObserveResult } from "../change/observe.js";

/** The observe module loads the check engine; it is imported only when a probe runs. */
let observing: typeof import("../change/observe.js") | undefined;
import { policyOf } from "../change/policy.js";
import { renderTerminal } from "../change/render/terminal.js";
import { fixedGeneratorRef, lockstepVersion } from "../generator-identity.js";
import { EngineRefused, type EngineOptions } from "../change/wire/engine.js";
import { EngineFailed } from "../change/wire/oasdiff.js";
import { EXIT } from "../exit-policy.js";
import { inputsOf, type GenerationInputs, type KitSources } from "../kit/inputs.js";
import { invocationCwd, type ProjectConfig } from "../project.js";
import type { RuntimeContext } from "../runtime/context.js";
import { findCommand, type CommandContext, type FlagSpec } from "./registry.js";

/* ------------------------------------------------------------------------
 * Shared by the change commands.
 * --------------------------------------------------------------------- */

/** A wrong argument: printed with the command's help pointer, exit 2. */
export class UsageError extends Error {}

export interface ParsedArgs {
  positionals: string[];
  values: ReadonlyMap<string, readonly string[]>;
  booleans: ReadonlySet<string>;
}

/** argv read against a row's FlagSpec list: a value flag takes the next word, whatever it looks like. */
export function parseArgs(argv: readonly string[], flags: readonly FlagSpec[]): ParsedArgs {
  const kinds = new Map(flags.map((flag) => [flag.name as string, flag.kind]));
  const positionals: string[] = [];
  const values = new Map<string, string[]>();
  const booleans = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]!;
    if (item === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    const kind = kinds.get(item);
    if (kind === "value") {
      const value = argv[i + 1];
      if (value === undefined || (value.startsWith("--") && kinds.has(value))) throw new UsageError(`${item} requires a value`);
      values.set(item, [...(values.get(item) ?? []), value]);
      i += 1;
      continue;
    }
    if (kind === "boolean") {
      booleans.add(item);
      continue;
    }
    if (item.startsWith("-") && item !== "-") continue;
    positionals.push(item);
  }
  return { positionals, values, booleans };
}

/** The FlagSpec list of a command row (src/commands/index.ts). */
export function rowFlags(command: string): readonly FlagSpec[] {
  const flags = findCommand(command)?.flags;
  return Array.isArray(flags) ? flags : [];
}

export function valueOf(args: ParsedArgs, name: string): string | undefined {
  return args.values.get(name)?.at(-1);
}

export function engineOptions(args: ParsedArgs): EngineOptions {
  const engine = valueOf(args, "--engine");
  if (engine !== undefined && engine !== "auto" && engine !== "oasdiff" && engine !== "native") throw new UsageError("--engine must be auto, oasdiff or native");
  return { ...(engine ? { engine } : {}), ...(args.booleans.has("--offline") ? { offline: true } : {}) };
}

const TARGET_WORDS: Readonly<Record<string, SurfaceTarget>> = { ts: "ts", typescript: "ts", python: "python", py: "python", go: "go", cli: "cli", mcp: "mcp" };

export function targetsOf(args: ParsedArgs): SurfaceTarget[] | undefined {
  const raw = valueOf(args, "--targets");
  if (raw === undefined) return undefined;
  const out: SurfaceTarget[] = [];
  for (const word of raw.split(",").map((part) => part.trim()).filter(Boolean)) {
    const target = TARGET_WORDS[word];
    if (!target) throw new UsageError(`--targets takes ts, python, go, cli and mcp, not ${word}`);
    if (!out.includes(target)) out.push(target);
  }
  if (!out.length) throw new UsageError("--targets needs at least one of ts, python, go, cli, mcp");
  return out;
}

/** One flag a change command refuses (exit 2): when it is given, the reason and what to use instead. */
export function refuseWhen(given: boolean, reason: string): void {
  if (given) throw new UsageError(reason);
}

/** Given on the command line: a value flag or a boolean. */
export function hasFlag(args: ParsedArgs, name: string): boolean {
  return args.values.has(name) || args.booleans.has(name);
}

/** --allow-private-spec-url governs only an api.spec URL; diff, pr-check and bump fetch none (shared refusal). */
export function refusePrivateSpecUrl(args: ParsedArgs, command: string, reads: string): void {
  refuseWhen(hasFlag(args, "--allow-private-spec-url"), `${command} --allow-private-spec-url is not read: it governs only a spec URL in lockstep.yaml's api.spec, and ${command} ${reads}. Remove it.`);
}

export function failOnOf(args: ParsedArgs): ReleasePolicy["failOn"] | undefined {
  const raw = valueOf(args, "--fail-on");
  if (raw === undefined) return undefined;
  if (raw !== "breaking" && raw !== "observed" && raw !== "never") throw new UsageError("--fail-on must be breaking, observed or never");
  return raw;
}

/** Written once and awaited, so a pipe gets every byte before the command returns (C12: `diff --json | wc -c`). */
export function writeAll(stream: NodeJS.WritableStream, text: string): Promise<void> {
  if (!text) return Promise.resolve();
  return new Promise((resolve, reject) => {
    stream.write(text, (error) => (error ? reject(error) : resolve()));
  });
}

/** What a change command writes to: stdout awaited, stderr as it comes. */
export interface CommandIo {
  out(text: string): Promise<void>;
  err(text: string): void;
}

export function ioOf(ctx: Pick<CommandContext, "stdout" | "stderr">): CommandIo {
  return { out: (text) => writeAll(ctx.stdout, text), err: (text) => void ctx.stderr.write(text) };
}

/** The generation inputs of one side of a change: the project's settings, the spec text, and the kit's sources when there is a kit. */
export function sideInputs(options: { input: string; text: string; project: ProjectConfig | undefined; cwd: string; sources?: KitSources; version?: string }): GenerationInputs {
  return inputsOf(options.sources ?? {}, {
    cwd: options.cwd,
    invoked: options.cwd,
    project: options.project ?? null,
    specOverride: options.input,
    specText: options.text,
    ...(options.version ? { version: options.version } : {}),
    // Both sides are generated in memory by this one build, so their records name the same generator and
    // never differ by it: the build's tree digest (a hash of dist, about 25 ms) is not taken.
    generator: fixedGeneratorRef(lockstepVersion()),
  });
}

/** The engine's refusals and crashes, and a wrong argument, are "cannot judge": one line on stderr, exit 2. Anything else is rethrown. */
export function engineErrorExit(error: unknown, io: CommandIo, command: string): number {
  if (error instanceof EngineRefused) {
    io.err(`${command}: the wire engine was refused (${error.code}): ${error.message}\n`);
    return EXIT.cannotJudge;
  }
  if (error instanceof EngineFailed) {
    io.err(`${command}: the wire engine failed: ${error.message}${error.stderrTail ? `\n${error.stderrTail}` : ""}\nPass --engine native to compare the two documents with Lockstep's own differ.\n`);
    return EXIT.cannotJudge;
  }
  if (error instanceof UsageError) {
    io.err(`${error.message}\nRun lockstep help ${command}.\n`);
    return EXIT.cannotJudge;
  }
  throw error;
}

/** Success on the reduced native fallback is not a pass: exit 3 (design-pr8 3.2). */
export function reducedOr(set: ChangeSet, code: number): number {
  return code === EXIT.ok && set.verdict.reducedCoverage ? EXIT.reducedCoverage : code;
}

/** The project and spec reader a change command starts from. */
export interface SpecOptions {
  cwd: string;
  project: ProjectConfig | undefined;
  /** Reads a spec argument: the path resolved from where the user typed it, and its text (a URL dispatch already fetched). */
  read(ref: string): { input: string; text: string };
  /** The remote $ref documents --fetch-refs read before the command ran. */
  remote?: RemoteDocs;
}

/** The options as the CLI resolved them: the project file (--config), and specs by path or prefetched URL. */
export async function cliOptions(argv: readonly string[]): Promise<SpecOptions> {
  const { projectOf, remoteRefOptions, sources, specRef } = await import("./spec-load.js");
  const remote = remoteRefOptions();
  return {
    cwd: invocationCwd(),
    project: projectOf([...argv]),
    ...(remote ? { remote } : {}),
    read(ref) {
      const input = specRef(ref);
      try {
        return { input, text: sources.read(input) };
      } catch (error) {
        throw new UsageError(error instanceof Error ? error.message : String(error));
      }
    },
  };
}

/* ------------------------------------------------------------------------
 * diff.
 * --------------------------------------------------------------------- */

const STATUS_MARK: Readonly<Record<"added" | "removed" | "changed", string>> = { added: "+", removed: "-", changed: "~" };

/** The file deltas of a set, per package: what `regenerate` and `diff --files` print. */
export function formatFiles(set: ChangeSet): string {
  const lines = ["", "Generated files"];
  const buckets = Object.entries(set.files).filter(([, rows]) => rows.length).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (!buckets.length) lines.push("  No generated file changed.");
  for (const [bucket, rows] of buckets) {
    lines.push(`  ${bucket}: ${rows.length} file${rows.length === 1 ? "" : "s"}`);
    for (const row of rows) lines.push(`    ${STATUS_MARK[row.status]} ${row.path} (+${row.added} -${row.removed})`);
  }
  return `${lines.join("\n")}\n`;
}

/** The two specs of `diff` and `regenerate`: positionals, else evolve.before and evolve.after. */
export function specPair(args: ParsedArgs, options: SpecOptions, files: boolean, targets?: SurfaceTarget[]): ChangeInput {
  const project = options.project;
  const beforeRef = args.positionals[0] ?? project?.evolve?.before;
  const afterRef = args.positionals[1] ?? project?.evolve?.after;
  if (!beforeRef || !afterRef) throw new UsageError("Need two OpenAPI files, or evolve.before and evolve.after in lockstep.yaml.");
  return {
    base: sideInputs({ ...options.read(beforeRef), project, cwd: options.cwd }),
    head: sideInputs({ ...options.read(afterRef), project, cwd: options.cwd }),
    policy: policyOf(project),
    ...(targets ? { targets } : {}),
    labels: { base: beforeRef, head: afterRef },
    ...(files ? { files: true } : {}),
    ...(options.remote ? { remote: options.remote } : {}),
  };
}

export async function runDiff(argv: readonly string[], io: CommandIo, runtime: RuntimeContext, options: SpecOptions): Promise<number> {
  try {
    const args = parseArgs(argv, rowFlags("diff"));
    // The observe pass sends only the --token-env bearer credential. Accepting --header and dropping it would probe a
    // host that needs an API-key header without it and report its 401s as what broke.
    refuseWhen(args.values.has("--header"), "diff --header is not supported: the observe pass sends only the --token-env credential (Authorization: Bearer). Remove --header, or observe a host that takes a bearer token.");
    // The impact scan that named scenario flows is gone, and observe finds path ids by walking the spec's own list
    // reads: a scenario file would change nothing.
    refuseWhen(args.values.has("--scenarios"), "diff --scenarios is not supported: the report no longer names scenario flows, and --observe finds path ids by walking the spec's list reads. Remove --scenarios; to send your own values to a host, run lockstep check --base-url <url> --cases <file>.");
    refusePrivateSpecUrl(args, "diff", "fetches the URLs given as arguments without it");
    const probing = args.booleans.has("--observe");
    refuseWhen(args.values.has("--base-url") && !probing, "diff --base-url needs --observe: without it diff sends no request, so the host would not be read.");
    // bootstrap puts the token of --token-env or --token-stdin on argv as --token; only a live probe sends it.
    refuseWhen(args.values.has("--token") && !(probing && args.values.has("--base-url")), "diff reads --token-env and --token-stdin only with --observe --base-url, the one diff that sends a request to a host. Remove the token flag.");
    const targets = targetsOf(args);
    const input: ChangeInput = {
      ...specPair(args, options, args.booleans.has("--files"), targets),
      ...(args.booleans.has("--no-witness") ? { witness: "skip" as const } : {}),
      // The terminal report prints no spec line; only --json carries them.
      lines: args.booleans.has("--json"),
    };
    const set = await buildChangeSet(input, runtime, engineOptions(args));
    let observe: ObserveResult[] | undefined;
    const baseUrl = valueOf(args, "--base-url");
    if (probing) {
      const token = valueOf(args, "--token");
      observe = await (observing ??= await import("../change/observe.js")).observeChangeSet(set, { base: loadedSpec(input.base), head: loadedSpec(input.head) }, { ...(baseUrl ? { baseUrl } : {}), ...(token ? { token } : {}) }, runtime);
    }
    if (args.booleans.has("--json")) {
      const extra = observe ? { observe: observing!.observeSummary(set, observe, baseUrl ? "base-url" : "stand-in"), observed: observe } : {};
      await io.out(changeSetJson({ ...set, ...extra }));
    } else {
      await io.out(renderTerminal({ set, specPath: input.labels?.head ?? input.head.spec.input, ...(observe ? { observe } : {}), detail: true }));
      if (args.booleans.has("--files")) await io.out(formatFiles(set));
    }
    const observedFailures = observe?.filter((row) => row.outcome === "failed").length ?? 0;
    const failing = (args.booleans.has("--fail-on-predicted") && set.verdict.conclusion === "failure") || observedFailures > 0;
    return reducedOr(set, failing ? EXIT.finding : EXIT.ok);
  } catch (error) {
    return engineErrorExit(error, io, "diff");
  }
}

export async function run(ctx: CommandContext): Promise<number> {
  return runDiff(ctx.argv, ioOf(ctx), ctx.runtime, await cliOptions(ctx.argv));
}
