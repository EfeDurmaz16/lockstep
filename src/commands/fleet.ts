// lockstep fleet: typed sources in, the judged report out (design PR 10 section 3.11). The sources become an
// inventory with one family (src/org/judged/explicit.ts), and the run is the same pipeline as `org --depth judged`:
// facts, the judged findings, fix plans, checks. --json prints the lockstep.fleet/v1 view; --out writes fleet.json
// (the view), report.json and report.html. Exit 0 when nothing shown is at high or above, 1 when something is, 2
// when the run is incomplete or nothing could be judged.
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { JudgedReport } from "../org/report/model.js";
import type { RuntimeContext } from "../runtime/index.js";
import { FLEET_FLAGS } from "./index.js";
import type { CommandContext, FlagSpec } from "./registry.js";

export class UsageError extends Error {}

export interface ParsedArgs {
  positionals: string[];
  values: Map<string, string[]>;
  booleans: Set<string>;
}

/**
 * argv against one FlagSpec list: the list the command table checks and the help page prints, so a flag cannot be
 * accepted and unlisted. Value flags may repeat. Throws UsageError for an unknown flag or a value flag with no value.
 */
export function parseArgs(argv: readonly string[], specs: readonly FlagSpec[], command: string): ParsedArgs {
  const out: ParsedArgs = { positionals: [], values: new Map(), booleans: new Set() };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i]!;
    if (!item.startsWith("--")) {
      out.positionals.push(item);
      continue;
    }
    const spec = specs.find((row) => row.name === item);
    if (!spec) throw new UsageError(`unknown flag ${item} for lockstep ${command}. Run lockstep help ${command}.`);
    if (spec.kind === "boolean") {
      out.booleans.add(item);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) throw new UsageError(`${item} needs a value`);
    out.values.set(item, [...(out.values.get(item) ?? []), next]);
    i += 1;
  }
  return out;
}

export interface CommandIo {
  out(text: string): void;
  err(text: string): void;
}

/** report.json and report.html into `dir`; the files a judged run always writes there. Returns the names written. */
export async function writeJudgedFiles(dir: string, report: JudgedReport, options: { showScore?: boolean } = {}): Promise<string[]> {
  const [{ toJudgedJson }, { renderJudgedHtml }] = await Promise.all([import("../org/report/model.js"), import("../org/report/page.js")]);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "report.json"), toJudgedJson(report));
  writeFileSync(join(dir, "report.html"), renderJudgedHtml(report, { ...(options.showScore ? { showScore: true } : {}) }));
  return ["report.json", "report.html"];
}

/** The judged options both doors share, from the flags they share. Exit 2 (a message) for a value that is wrong. */
export async function judgedOptionsFrom(
  parsed: { spec: string[]; docs?: string; prove: boolean; proveOn?: string; baseline?: string; minSeverity?: string; sandboxBaseUrl?: string; sandboxTokenEnv?: string },
  runtime: RuntimeContext,
): Promise<import("../org/judged/types.js").JudgedOptions> {
  const { DEFAULT_JUDGED_BUDGET } = await import("../org/judged/types.js");
  if (parsed.proveOn !== undefined && parsed.proveOn !== "host" && parsed.proveOn !== "container") throw new UsageError("--prove-on is host or container");
  if (parsed.proveOn !== undefined && !parsed.prove) throw new UsageError("--prove-on says where the proofs run; it does nothing without --prove");
  const severities = ["critical", "high", "medium", "low", "info"];
  if (parsed.minSeverity !== undefined && !severities.includes(parsed.minSeverity)) throw new UsageError("--min-severity is high, medium or low");
  if (parsed.sandboxTokenEnv !== undefined && parsed.sandboxBaseUrl === undefined) throw new UsageError("--sandbox-token-env names the credential of --sandbox-base-url; give the URL too");
  if (parsed.sandboxTokenEnv !== undefined && !runtime.creds.get(parsed.sandboxTokenEnv)) {
    throw new UsageError(`--sandbox-token-env ${parsed.sandboxTokenEnv}: no credential by that name reached Lockstep (it is unset, or not allowed; pass --pass-env ${parsed.sandboxTokenEnv})`);
  }
  if (parsed.sandboxBaseUrl !== undefined && !/^https?:\/\//i.test(parsed.sandboxBaseUrl)) throw new UsageError("--sandbox-base-url takes an http or https URL");
  for (const file of parsed.spec) if (!/^https?:\/\//i.test(file) && !existsSync(resolve(runtime.cwd, file))) throw new UsageError(`--spec ${file} does not exist`);
  let baseline: import("../suppress/index.js").Baseline | undefined;
  if (parsed.baseline !== undefined) {
    const { loadBaseline } = await import("../suppress/index.js");
    try {
      baseline = loadBaseline(resolve(runtime.cwd, parsed.baseline));
    } catch (error) {
      throw new UsageError(`--baseline ${parsed.baseline}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    // As typed: the report names the spec the way the user wrote it, so no path of this machine enters it.
    ...(parsed.spec.length ? { spec: parsed.spec } : {}),
    ...(parsed.docs !== undefined ? { docs: parsed.docs } : {}),
    ...(parsed.sandboxBaseUrl !== undefined ? { sandbox: { baseUrl: parsed.sandboxBaseUrl, ...(parsed.sandboxTokenEnv ? { credential: parsed.sandboxTokenEnv } : {}) } } : {}),
    prove: parsed.prove,
    ...(parsed.proveOn === "host" ? { proveWhere: "host" as const } : {}),
    ...(parsed.minSeverity !== undefined ? { minSeverity: parsed.minSeverity as import("../findings/index.js").Severity } : {}),
    ...(baseline ? { baseline } : {}),
    budget: { ...DEFAULT_JUDGED_BUDGET },
  };
}

/** Kits Lockstep generates, from PR 8's train manifest of the working directory; none when there is no manifest or it cannot be read. */
export async function generatedTargets(runtime: RuntimeContext, io: CommandIo): Promise<import("../org/fix/plan.js").FixContext["generatedTarget"]> {
  const [{ loadTrain }, { trainTargets }] = await Promise.all([import("../train/manifest.js"), import("../org/fix/plan.js")]);
  try {
    return trainTargets(loadTrain(runtime.cwd));
  } catch (error) {
    io.err(`lockstep: the train manifest could not be read, so no finding is planned as a regeneration: ${error instanceof Error ? error.message : String(error)}\n`);
    return trainTargets(undefined);
  }
}

const USAGE = "usage: lockstep fleet <label=source>... [--spec file]... [--docs url|dir] [--title text] [--no-registry] [--json] [--out dir] [--prove] [--baseline file]";

/** The library entry: runs the fleet door and writes through `io`. Returns the exit code. */
export async function runFleet(argv: readonly string[], runtime: RuntimeContext, io: CommandIo): Promise<number> {
  let parsed: ParsedArgs;
  let options: import("../org/judged/types.js").JudgedOptions;
  const last = (name: string): string | undefined => parsed.values.get(name)?.at(-1);
  try {
    parsed = parseArgs(argv, FLEET_FLAGS, "fleet");
    if (parsed.positionals.length === 0) throw new UsageError("lockstep fleet needs at least one source");
    options = await judgedOptionsFrom(
      {
        spec: parsed.values.get("--spec") ?? [],
        ...(last("--docs") !== undefined ? { docs: last("--docs")! } : {}),
        prove: parsed.booleans.has("--prove"),
        ...(last("--prove-on") !== undefined ? { proveOn: last("--prove-on")! } : {}),
        ...(last("--baseline") !== undefined ? { baseline: last("--baseline")! } : {}),
      },
      runtime,
    );
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.err(`${error.message}\n${USAGE}\n`);
    return 2;
  }
  // Two small modules first (the reader's is loaded at CLI start for a command that reads source), so the reads start
  // before the judged pipeline's modules load; the sources are then resolved while those load.
  const [{ parseSources }, { readSdkIsolated }] = await Promise.all([import("../org/judged/labels.js"), import("../read/isolate.js")]);
  const typed = parseSources(parsed.positionals);
  // Folders typed with distinct labels keep those labels, so their reads start now, before the inventory walks them.
  const labels = typed.map((source) => source.label);
  const distinct = labels.every((label) => label !== undefined) && new Set(labels).size === labels.length;
  const prefetched = new Map<string, { label: string; read: ReturnType<typeof readSdkIsolated> }>();
  for (const source of distinct ? typed : []) {
    if (/^[a-z]+:/i.test(source.source)) continue;
    const root = resolve(runtime.cwd, source.source);
    if (prefetched.has(root) || !statSync(root, { throwIfNoEntry: false })?.isDirectory()) continue;
    prefetched.set(root, { label: source.label!, read: readSdkIsolated(root, { label: source.label!, kind: "sdk", deadlineMs: options.budget.readDeadlineMs }) });
  }
  // One turn of the event loop, so the read jobs reach their workers before the imports below load (and compile) the
  // judged pipeline's module graph on this thread.
  if (prefetched.size) await new Promise<void>((resolveTurn) => setImmediate(resolveTurn));
  const rest = Promise.all([
    import("../org/judged/run.js"),
    import("../org/facts.js"),
    import("../org/report/facts.js"),
    import("../org/report/fleet-view.js"),
    import("../org/report/page.js"),
    import("../org/fix/prove.js"),
  ]);
  const [{ explicitInventory }, { memoryFactStore }] = await Promise.all([import("../org/judged/explicit.js"), import("../org/store.js")]);
  const registry = !parsed.booleans.has("--no-registry");
  const title = last("--title");
  const docs = last("--docs");
  const now = runtime.now();
  const resolving = explicitInventory(typed, runtime, { registry, store: memoryFactStore(() => now), ...(title ? { title } : {}), ...(docs ? { docs } : {}) });
  const [[{ buildJudgedReport }, { deriveFacts }, { buildFactsReport }, { toFleetV1 }, { renderJudgedText }, { HOST_PROOF_WARNING }], { inventory, sources }] = await Promise.all([rest, resolving]);
  // The typed sources are read all at once, as the old fleet read them; the reader's worker pool caps the count.
  options = { ...options, budget: { ...options.budget, readConcurrency: Math.max(sources.size, 1) } };
  for (const skipped of inventory.skipped) io.err(`lockstep fleet: ${skipped.repo} could not be read: ${skipped.detail ?? skipped.reason}\n`);
  const derived = deriveFacts(inventory);
  const factsReport = buildFactsReport(inventory, derived, { version: runtime.version, now, command: `lockstep fleet ${argv.join(" ")}` });
  if (options.proveWhere === "host") io.err(`${HOST_PROOF_WARNING}\n`);
  let report: JudgedReport;
  try {
    report = await buildJudgedReport({ inventory, facts: derived, factsReport, options, sources, prefetched }, runtime, { generatedTarget: await generatedTargets(runtime, io) });
  } catch (error) {
    io.err(`lockstep fleet: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const view = toFleetV1(report);
  const viewJson = `${JSON.stringify(view, null, 2)}\n`;
  const out = last("--out");
  if (out) {
    const dir = resolve(runtime.cwd, out);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "fleet.json"), viewJson);
    await writeJudgedFiles(dir, report);
    io.err(`wrote ${join(dir, "fleet.json")}, report.json and report.html\n`);
  }
  io.out(parsed.booleans.has("--json") ? viewJson : renderJudgedText(report));
  // The exit code the view states: an unread source makes the run partial (judgeInventory), and a source that is not
  // judged keeps the run from saying "no drift" (docs/fleet.md).
  return view.summary.exit;
}

export async function run({ argv, runtime, stdout, stderr }: CommandContext): Promise<number> {
  return runFleet(argv, runtime, { out: (text) => void stdout.write(text), err: (text) => void stderr.write(text) });
}
