/**
 * `lockstep generate`. The checker processes of the TypeScript gate start first: at the CLI entry
 * (src/emit/ts-check-entry.ts), else here, before the generation modules load (about 45 ms on a fast machine), so
 * their warm-up overlaps that load too; the rest is src/commands/generate-kit.ts.
 */
import { gateTargets } from "../emit/gate-flags.js";
import { startTsChecks } from "../emit/ts-check.js";
import { parseRendererOverride, type RendererOverrides } from "../surfaces/registry.js";
import { startTranspileWorkers } from "../ts-transpile.js";
import { exitAfterOutput } from "./exit.js";
import type { CommandContext } from "./registry.js";
import type { PublishConfig } from "../project.js";
import type { RuntimeContext } from "../runtime/context.js";
import type { Digest } from "../source/document.js";

/**
 * Hidden and repeatable: `--renderer <surface>=<legacy|contract>` picks the renderer of the CLI, the MCP server or
 * the docs for one run, over the switch files (src/surfaces/<surface>/enabled.ts), so a contract renderer can be
 * measured before its switch flips (scripts/pr7/lockstep-contract.mjs). Removed with the legacy renderers (stage
 * x1-switch-cut). Not in help.
 */
export const RENDERER_FLAG = "--renderer";

/** The `--renderer` values of an argv, or the first one that is wrong. A surface named twice keeps the last. */
export function rendererOverrides(argv: readonly string[]): { renderers?: RendererOverrides } | { error: string } {
  const renderers: RendererOverrides = {};
  for (let at = 0; at < argv.length; at += 1) {
    if (argv[at] !== RENDERER_FLAG) continue;
    const value = argv[at + 1];
    if (value === undefined || value.startsWith("-")) return { error: `${RENDERER_FLAG} needs <surface>=<legacy|contract>` };
    const parsed = parseRendererOverride(value);
    if ("error" in parsed) return parsed;
    renderers[parsed.surface] = parsed.kind;
    at += 1;
  }
  return Object.keys(renderers).length ? { renderers } : {};
}

/**
 * Transpile workers generate runs. One: its compiles fit in the time the main thread renders the other groups.
 * Paired, 7 rounds: two or three workers were no faster on petstore (0.73 s, 0.72 s against 0.72 s) or GitHub
 * (6.17 s against 6.01 s) and each added about 90 MB of peak memory.
 */
const TRANSPILE_WORKERS = 1;

export async function run(context: CommandContext): Promise<void> {
  const targets = gateTargets(context.argv);
  if ("error" in targets) {
    process.stderr.write(`${targets.error}\n`);
    return exitAfterOutput(2);
  }
  // A wrong --renderer value is a usage error, said before anything starts.
  const renderers = rendererOverrides(context.argv);
  if ("error" in renderers) {
    process.stderr.write(`${renderers.error}\n`);
    return exitAfterOutput(2);
  }
  // The typecheck processes load the compiler and parse the standard library while the kit is generated. The CLI
  // entry started them already (src/emit/ts-check-entry.ts); a library caller or a test gets them started here.
  const tsChecks = targets.targets.includes("ts") ? (context.tsChecks ?? startTsChecks(context.runtime.spawn)) : undefined;
  // The transpile workers load the compiler meanwhile too, and compile the kit's modules beside generation.
  const stopTranspiles = startTranspileWorkers(TRANSPILE_WORKERS);
  // The registry name check asks the network while the kit renders; it never fails generation by itself.
  const nameCheck = publishNameCheck(context);
  try {
    const { generate } = await import("./generate-kit.js");
    await generate(context, targets.targets, tsChecks);
  } finally {
    // A no-op once the gates ran; stops the processes when generation threw before it reached them.
    if (tsChecks && typeof tsChecks !== "string") tsChecks.close();
    stopTranspiles?.();
  }
  await printWrittenNotices(context, nameCheck);
}

/* ----------------------------------------------------------------------------
 * Notices after the kit is written (design-pr7 stage m2): the npm name check and the stale recordings count.
 * ------------------------------------------------------------------------- */

/** One registry request may take this long; the whole check, this long. Past either, the name is "not checked". */
export const NAME_CHECK_REQUEST_MS = 4_000;
export const NAME_CHECK_TOTAL_MS = 6_000;

export interface NameCheck {
  readonly name: string;
  /** taken: published from another repository. unchecked: no answer, or no repository to compare. */
  readonly verdict: "free" | "ours" | "taken" | "unchecked";
  readonly notice?: string;
}

/**
 * Whether publish.npm.name already belongs to another package (decision D9: a kit prints a registry name only when
 * the project set it, and the project should own it). deps.dev, then the npm registry, through the runtime's
 * network policy. Only when the project set a name; no request otherwise. Never throws.
 */
export async function checkPublishName(runtime: RuntimeContext, publish: PublishConfig | undefined, limits: { requestMs?: number; totalMs?: number } = {}): Promise<NameCheck | undefined> {
  const name = publish?.npm?.name;
  if (!name) return undefined;
  const unchecked = (why: string): NameCheck => ({ name, verdict: "unchecked", notice: `publish: npm name ${name} not checked (${why}).` });
  try {
    const { githubRepoOf, policyTransport, registryClientOver } = await import("../org/registry.js");
    const { memoryFactStore } = await import("../org/store.js");
    const requestMs = limits.requestMs ?? NAME_CHECK_REQUEST_MS;
    const timed: RuntimeContext["http"] = (url, init) => runtime.http(url, { ...init, policy: { ...init?.policy, timeoutMs: requestMs } });
    const now = () => runtime.now();
    const client = registryClientOver(policyTransport(timed), { endpoints: runtime.endpoints, store: memoryFactStore(now), now });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), limits.totalMs ?? NAME_CHECK_TOTAL_MS);
      timer.unref();
    });
    const fact = await Promise.race([client.lookupPackage({ system: "npm", name }), late]).finally(() => clearTimeout(timer));
    if (!fact || fact.status === "unknown") return unchecked("the registry did not answer");
    if (fact.status === "not-found") return { name, verdict: "free" };
    const theirs = githubRepoOf(fact.sourceRepo?.url);
    if (!theirs) return unchecked("the published package names no GitHub repository to compare with publish.repository");
    const ours = githubRepoOf(publish?.repository);
    if (ours && ours.owner === theirs.owner && ours.name === theirs.name) return { name, verdict: "ours" };
    return {
      name,
      verdict: "taken",
      notice: `publish: npm name ${name} is already published from ${fact.sourceRepo?.url ?? `github.com/${theirs.owner}/${theirs.name}`}, ${ours ? `not from publish.repository (${publish?.repository})` : "and publish.repository is not set"}. The kit's install lines name it; pick a name this project owns.`,
    };
  } catch (error) {
    return unchecked(error instanceof Error ? error.message : String(error));
  }
}

/** Starts the name check for the project generate reads; undefined when the project sets no npm name. */
function publishNameCheck({ argv, runtime }: CommandContext): Promise<NameCheck | undefined> {
  return (async () => {
    try {
      const { projectOf } = await import("./spec-load.js");
      return await checkPublishName(runtime, projectOf(argv)?.publish);
    } catch {
      // A project file generate cannot read fails generation itself, with its own message.
      return undefined;
    }
  })();
}

/**
 * How many entries of the kit's examples/recordings.json were recorded against a contract the operation no longer
 * has, read from the written kit: the catalog maps an example to its operation, lockstep.lock gives the operation's
 * current contract digest. Undefined when the kit has no recordings or the files do not agree on the graph.
 */
export async function staleRecordingsIn(out: string): Promise<{ stale: number; total: number } | undefined> {
  const { existsSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { RECORDINGS_FILE, parseRecordings, currentRecording } = await import("../examples/recordings.js");
  const { CATALOG_FILE, parseCatalog } = await import("../examples/catalog.js");
  const { readLockFile } = await import("../lock/v2.js");
  const recordingsPath = join(out, RECORDINGS_FILE);
  const catalogPath = join(out, CATALOG_FILE);
  if (!existsSync(recordingsPath) || !existsSync(catalogPath)) return undefined;
  const recordings = parseRecordings(readFileSync(recordingsPath, "utf8"));
  const read = parseCatalog(readFileSync(catalogPath, "utf8"));
  const { lock } = readLockFile(out);
  if (!lock || "problem" in read || read.catalog.graph !== lock.graph) return undefined;
  const { catalog } = read;
  const contractOf = new Map<string, Digest>();
  for (const unit of Object.values(lock.units)) if (unit.kind === "operation" && unit.route) contractOf.set(unit.route, unit.contract);
  const operationOf = new Map(catalog.entries.map((entry) => [entry.id, entry.operation] as const));
  let stale = 0;
  const ids = Object.keys(recordings.entries);
  for (const id of ids) {
    const operation = operationOf.get(id);
    const contract = operation === undefined ? undefined : contractOf.get(operation);
    if (!contract || !currentRecording(recordings.entries[id]!, contract)) stale += 1;
  }
  return { stale, total: ids.length };
}

/** Prints the notices of a written kit on stderr. A name another repository publishes fails a --strict run. */
async function printWrittenNotices({ argv }: CommandContext, nameCheck: Promise<NameCheck | undefined>): Promise<void> {
  const notices: string[] = [];
  const check = await nameCheck;
  if (check?.notice) notices.push(check.notice);
  if (check?.verdict === "taken" && argv.includes("--strict")) process.exitCode = 1;
  try {
    const { projectOf } = await import("./spec-load.js");
    const { generateOutOf } = await import("./shared.js");
    const recordings = await staleRecordingsIn(generateOutOf(argv, projectOf(argv)));
    if (recordings?.stale) {
      notices.push(`examples: ${recordings.stale} of ${recordings.total} recorded outputs were recorded against an older contract and are not shown; lockstep parity --record records them again.`);
    }
  } catch {
    // A recordings file generate could not read already failed generation with its own message.
  }
  for (const notice of notices) process.stderr.write(`${notice}\n`);
}
