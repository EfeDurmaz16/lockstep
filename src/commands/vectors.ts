// lockstep vectors (design-pr6 4.9): run the shared behavior vectors against generated kits or the runtimes,
// list them, or export the fixture specs' descriptors. Hidden infra command: CI, the bench criteria and the
// runtime lanes call it; a stranger never needs it.
//
//   lockstep vectors run [--subject kit|runtime] [--target ts,python,python-async,go] [--mint never,when-declared]
//                        [--area <a,b>] [--id <id>] [--cache-dir <dir>] [--json] [--pure]
//   lockstep vectors list [--area <a>] [--json]
//   lockstep vectors export --descriptors <file>
//   lockstep vectors descriptors [spec] --kit <dir> [--config <file>] [--json]
//
// `descriptors` reads the operation descriptors each language rendered in a generated kit back into data and
// compares them with descriptorJson for the spec the kit came from (gate G6-17); --json prints both sides.
//
// Exit 0 when every result is pass or skipped (a skipped target prints its reason on stderr), 1 on any fail,
// 2 on a usage error, a catalog that does not load, or a host that does not start.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { canonicalJson } from "../corpus-registry.js";
import { SDK_TARGETS, type SdkTarget } from "../emit/contract.js";
import { packageRoot } from "../package-root.js";
import { loadVectors, vectorSpecNames } from "../vectors/load.js";
import { runPure } from "../vectors/pure.js";
import { runVectors, totalsOf } from "../vectors/run.js";
import { descriptorsLock } from "../vectors/subjects.js";
import { MINT_MODES, VECTOR_AREAS, VECTOR_TARGETS, type MintMode, type VectorArea, type VectorResult, type VectorRunJson, type VectorTarget } from "../vectors/types.js";
import { arg, argsAll } from "./flags.js";
import type { CommandContext } from "./registry.js";

export const VECTOR_CACHE_DIR = ".vector-cache";
const ACTIONS = ["run", "list", "export", "descriptors"] as const;

class UsageError extends Error {}

/** A comma list flag (repeatable), each value one of `allowed`; `fallback` when the flag is absent. */
function listFlag<T extends string>(argv: string[], name: string, allowed: readonly T[], fallback: readonly T[]): T[] {
  const raw = argsAll(name, argv).flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean);
  if (!raw.length) return [...fallback];
  const wrong = raw.filter((value) => !(allowed as readonly string[]).includes(value));
  if (wrong.length) throw new UsageError(`${name} takes ${allowed.join(", ")}; got ${wrong.join(", ")}`);
  return [...new Set(raw)] as T[];
}

/** The flags that take a value, as the command row declares them. */
export const VECTOR_VALUE_FLAGS = ["--subject", "--target", "--mint", "--area", "--id", "--cache-dir", "--descriptors", "--kit", "--config"] as const;

/** The first word that is neither a flag nor a flag's value; "run" when there is none. */
function action(argv: string[]): (typeof ACTIONS)[number] {
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i]!;
    if ((VECTOR_VALUE_FLAGS as readonly string[]).includes(value)) {
      i += 1;
      continue;
    }
    if (value.startsWith("--")) continue;
    if (!(ACTIONS as readonly string[]).includes(value)) throw new UsageError(`lockstep vectors takes run, list, export or descriptors; got ${value}`);
    return value as (typeof ACTIONS)[number];
  }
  return "run";
}

function line(row: VectorResult): string {
  const head = `${row.status.padEnd(7)} ${row.target.padEnd(12)} ${row.mint.padEnd(13)} ${row.id}`;
  if (row.status === "skipped") return `${head}  (${row.why ?? "skipped"})`;
  return row.diffs.length ? `${head}\n${row.diffs.map((diff) => `          ${diff}`).join("\n")}` : head;
}

function summary(json: VectorRunJson): string {
  const parts = VECTOR_TARGETS.map((target) => {
    const total = json.totals[target];
    return `${target} ${total.pass} pass, ${total.fail} fail, ${total.skipped} skipped`;
  });
  return `vectors: ${parts.join("; ")} (${json.wallMs} ms)`;
}

/**
 * Where kits and host builds are kept. `--cache-dir` is a runtime flag (src/runtime/bootstrap.ts): dispatch takes it
 * out of argv and makes it the workspace root. A workspace root other than the default cache root therefore names
 * the flag's value; with no flag the vector cache is `.vector-cache` in the working dir. A library caller that hands
 * argv straight to run() may still pass the flag in argv.
 */
function cacheDirOf(ctx: CommandContext): string {
  const given = arg("--cache-dir", ctx.argv);
  if (given) return resolve(ctx.runtime.cwd, given);
  const xdg = ctx.runtime.env.get("XDG_CACHE_HOME");
  const defaultRoot = join(xdg && isAbsolute(xdg) ? xdg : join(ctx.runtime.env.get("HOME") ?? homedir(), ".cache"), "lockstep");
  const root = ctx.runtime.workspace.root;
  return resolve(root) !== resolve(defaultRoot) ? root : resolve(ctx.runtime.cwd, VECTOR_CACHE_DIR);
}

async function runAction(ctx: CommandContext, root: string): Promise<number> {
  const { argv } = ctx;
  const subject = arg("--subject", argv) ?? "kit";
  if (subject !== "kit" && subject !== "runtime") throw new UsageError(`--subject takes kit or runtime; got ${subject}`);
  const targets = listFlag<VectorTarget>(argv, "--target", VECTOR_TARGETS, VECTOR_TARGETS);
  const mint = listFlag<MintMode>(argv, "--mint", MINT_MODES, MINT_MODES);
  const areas = listFlag<VectorArea>(argv, "--area", VECTOR_AREAS, []);
  const ids = argsAll("--id", argv).flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean);
  const cacheDir = cacheDirOf(ctx);
  const json = argv.includes("--json");
  const log = (text: string): void => {
    ctx.stderr.write(`${text}\n`);
  };
  const run = await runVectors({
    subject,
    targets,
    mint,
    ...(areas.length ? { areas } : {}),
    ...(ids.length ? { ids } : {}),
    cacheDir,
    packageRootDir: root,
    spawn: ctx.runtime.spawn,
    log,
  });
  const results = [...run.results];
  if (argv.includes("--pure")) {
    const sdkTargets = [...new Set(targets.map((target): SdkTarget => (target === "python-async" ? "python" : target)))].filter((target) => SDK_TARGETS.includes(target));
    const pure = await runPure({ targets: sdkTargets, packageRootDir: root, spawn: ctx.runtime.spawn });
    for (const row of pure) if (row.status === "skipped") log(`vectors: ${row.id}: ${row.why ?? "skipped"}`);
    results.push(...pure);
  }
  const report: VectorRunJson = { schema: "lockstep.vectors/v1", results, totals: totalsOf(results), wallMs: run.wallMs };
  for (const error of run.hostErrors) log(`vectors: host error: ${error}`);
  if (json) ctx.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    for (const row of results) ctx.stdout.write(`${line(row)}\n`);
    ctx.stdout.write(`${summary(report)}\n`);
  }
  if (run.hostErrors.length) return 2;
  return results.some((row) => row.status === "fail") ? 1 : 0;
}

function listAction(ctx: CommandContext, root: string): number {
  const areas = listFlag<VectorArea>(ctx.argv, "--area", VECTOR_AREAS, []);
  const vectors = loadVectors(root, areas.length ? { areas } : undefined);
  if (ctx.argv.includes("--json")) {
    ctx.stdout.write(`${JSON.stringify({ schema: "lockstep.vectors-list/v1", vectors: vectors.map((vector) => ({ id: vector.id, area: vector.area, title: vector.title, spec: vector.spec, opKey: vector.opKey, targets: vector.targets ?? VECTOR_TARGETS, covers: vector.covers ?? [] })) }, null, 2)}\n`);
    return 0;
  }
  for (const vector of vectors) ctx.stdout.write(`${vector.id}  ${vector.title}\n`);
  ctx.stdout.write(`${vectors.length} ${vectors.length === 1 ? "vector" : "vectors"}\n`);
  return 0;
}

function exportAction(ctx: CommandContext, root: string): number {
  const out = arg("--descriptors", ctx.argv);
  if (!out) throw new UsageError("lockstep vectors export needs --descriptors <file>");
  const specs = vectorSpecNames(root);
  if (!specs.length) throw new Error("no fixture specs under runtime/vectors/specs");
  const path = resolve(ctx.runtime.cwd, out);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${canonicalJson(descriptorsLock(root, specs))}\n`);
  ctx.stdout.write(`wrote ${path} (${specs.length} ${specs.length === 1 ? "spec" : "specs"})\n`);
  return 0;
}

/** The words after the action that are not flags or flag values: `descriptors` takes the spec as the first. */
function operands(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i]!;
    if ((VECTOR_VALUE_FLAGS as readonly string[]).includes(value)) {
      i += 1;
      continue;
    }
    if (!value.startsWith("--")) out.push(value);
  }
  return out.slice(1);
}

async function descriptorsAction(ctx: CommandContext): Promise<number> {
  const kitArg = arg("--kit", ctx.argv);
  if (!kitArg) throw new UsageError("lockstep vectors descriptors needs --kit <dir>");
  const kitDir = resolve(ctx.runtime.cwd, kitArg);
  const [spec, ...rest] = operands(ctx.argv);
  if (rest.length) throw new UsageError(`lockstep vectors descriptors takes one spec; got ${[spec, ...rest].join(" ")}`);
  const config = arg("--config", ctx.argv);
  // The spec and settings as generate reads them, with the kit's own lock, so the model is the one the kit was planned with.
  const argv = [...(spec ? [spec] : []), ...(config ? ["--config", config] : [])];
  const [{ graphOfView }, { planClient }, shared, parity] = await Promise.all([
    import("../graph/legacy.js"),
    import("../client/plan.js"),
    import("./shared.js"),
    import("../vectors/kit-descriptors.js"),
  ]);
  const project = shared.projectOf(argv);
  const file = shared.specFrom(argv, project);
  const { inputs, view } = shared.commandGeneration(argv, project, kitDir, file, shared.sources.read(file));
  const graph = graphOfView(view);
  const dump = parity.kitDescriptors(kitDir, planClient(graph, inputs.client, inputs.lock), graph);
  const problems = parity.parityProblems(dump);
  const errors = SDK_TARGETS.flatMap((target) => dump.targets[target].errors.map((error) => `${target}: ${error}`));
  if (ctx.argv.includes("--json")) ctx.stdout.write(`${JSON.stringify({ ...dump, problems, errors }, null, 2)}\n`);
  else {
    for (const target of SDK_TARGETS) {
      const row = dump.targets[target];
      const own = problems.filter((problem) => problem.target === target);
      ctx.stdout.write(`${target}: ${Object.keys(row.rendered).length} rendered in ${row.files.length} files, ${Object.keys(row.expected).length} expected, ${own.length} ${own.length === 1 ? "problem" : "problems"}\n`);
      for (const problem of own) ctx.stdout.write(`  ${problem.problem.padEnd(7)} ${problem.key}\n`);
    }
    for (const error of errors) ctx.stdout.write(`error ${error}\n`);
  }
  return problems.length || errors.length ? 1 : 0;
}

export async function run(ctx: CommandContext): Promise<number> {
  const root = packageRoot();
  try {
    switch (action(ctx.argv)) {
      case "run":
        return await runAction(ctx, root);
      case "list":
        return listAction(ctx, root);
      case "export":
        return exportAction(ctx, root);
      case "descriptors":
        return await descriptorsAction(ctx);
    }
  } catch (error) {
    ctx.stderr.write(`lockstep vectors: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}
