import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareTables, isGreenTable, latestGreen, readTable, type CompareOptions } from "./compare.js";
import { loadManifest, parseCandidates, parseManifest, parseShard, select } from "./manifest.js";
import { materialize } from "./fetch.js";
import { pinCandidates } from "./pin.js";
import { renderMarkdown, renderVerdict, summarize } from "./report.js";
import { DEFAULT_PYTHON, preflightPython, runCorpus, unmeasured, type Toolchain } from "./run.js";
import type { GateManifest, GateTable, SpecResult } from "./types.js";

const USAGE = `corpus gate: acceptance over frozen public OpenAPI specs

  run      [--smoke | --only a,b | --shard i/n] [--cli dist/src/cli.js] [--jobs N]
           [--budget-minutes M] [--check-limit N] [--timeout-scale X] [--heap-mb N]
           [--cache DIR] [--work DIR] [--keep] [--out PATH] [--baseline PATH|none]
           [--subject-commit SHA] [--manifest PATH] [--python "cmd args"]
           [--require-baseline] [--max-uncompared N] [--accept id,id]
  compare  TABLE.json [--baseline PATH] [--write] [--require-baseline] [--max-uncompared N] [--accept id,id]
  merge    SHARD.json... --out PATH [--baseline PATH|none] [--manifest PATH] [--require-baseline] [--accept id,id]
  fetch    [--smoke | --only a,b] [--cache DIR]
  pin      [--candidates PATH] [--manifest PATH] [--version V] [--limit N] [--cache DIR]
           [--archive] [--repin id,id]

Exit 0 when green or baseline, 1 when a spec got worse, 2 on a usage or environment error.
`;

const root = process.cwd();
const DEFAULT_MANIFEST = "corpus/gate/manifest.json";
const DEFAULT_CANDIDATES = "corpus/gate/candidates.json";
const RESULTS_DIR = "corpus/gate/results";

class UsageError extends Error {}

function flag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new UsageError(`${name} needs a value`);
  return value;
}

function numberFlag(argv: string[], name: string, fallback: number): number {
  const raw = flag(argv, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new UsageError(`${name} must be a positive number`);
  return value;
}

function numberFlagOrZero(argv: string[], name: string, fallback: number): number {
  const raw = flag(argv, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new UsageError(`${name} must be a whole number`);
  return value;
}

/** The flags each command reads. Anything else is refused before any work starts. */
const OPTIONS = {
  run: {
    valued: ["--only", "--shard", "--cli", "--jobs", "--budget-minutes", "--check-limit", "--timeout-scale", "--heap-mb", "--cache", "--work", "--out", "--baseline", "--subject-commit", "--manifest", "--python", "--max-uncompared", "--accept"],
    switches: ["--smoke", "--keep", "--require-baseline"],
    positional: 0,
  },
  compare: { valued: ["--baseline", "--max-uncompared", "--accept"], switches: ["--write", "--require-baseline"], positional: 1 },
  merge: { valued: ["--out", "--baseline", "--manifest", "--max-uncompared", "--accept"], switches: ["--require-baseline"], positional: Infinity },
  fetch: { valued: ["--only", "--cache", "--manifest"], switches: ["--smoke"], positional: 0 },
  pin: { valued: ["--candidates", "--manifest", "--version", "--limit", "--cache", "--repin"], switches: ["--archive"], positional: 0 },
} as const;

type Command = keyof typeof OPTIONS;

/**
 * Refuse unknown options and stray arguments. A typo such as `--smok`, or several flags
 * glued into one argument by an unsplit shell variable, would otherwise be ignored and
 * start a full 100-spec run.
 */
function checkArgs(command: Command, argv: string[]): void {
  const { valued, switches, positional } = OPTIONS[command];
  let seen = 0;
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index] as string;
    if ((valued as readonly string[]).includes(value)) index += 1;
    else if ((switches as readonly string[]).includes(value)) continue;
    else if (value.startsWith("-")) throw new UsageError(`unknown option ${value} for ${command}`);
    else if (++seen > positional) throw new UsageError(`unexpected argument ${value} for ${command}`);
  }
}

function positionalArgs(argv: string[], valued: readonly string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index] as string;
    if (valued.includes(value)) index += 1;
    else if (!value.startsWith("--")) out.push(value);
  }
  return out;
}

function defaultCache(): string {
  return join(homedir(), ".cache", "lockstep", "corpus-gate");
}

function toolchain(argv: string[]): Toolchain {
  const require = createRequire(import.meta.url);
  const cli = resolve(flag(argv, "--cli") ?? join(dirname(fileURLToPath(import.meta.url)), "..", "cli.js"));
  if (!existsSync(cli)) throw new UsageError(`--cli ${cli} does not exist; run pnpm build first`);
  const tsc = join(dirname(require.resolve("typescript/package.json")), "bin", "tsc");
  const typeRoots = dirname(dirname(require.resolve("@types/node/package.json")));
  const pythonRaw = flag(argv, "--python");
  const python = pythonRaw
    ? { command: pythonRaw.split(/\s+/)[0] as string, args: pythonRaw.split(/\s+/).slice(1) }
    : DEFAULT_PYTHON;
  return { cli, tsc, typeRoots, python, heapMb: numberFlag(argv, "--heap-mb", 6144) };
}

/** The commit of the CLI under test, read from the checkout that holds it. Undefined for an exported tree. */
function subjectOf(cli: string, override?: string): GateTable["subject"] {
  // Record the CLI relative to its own package, so a table names "dist/src/cli.js", not a scratch path.
  let packageRoot = dirname(cli);
  while (!existsSync(join(packageRoot, "package.json")) && dirname(packageRoot) !== packageRoot) packageRoot = dirname(packageRoot);
  const rel = relative(packageRoot, cli) || cli;
  if (override) return { cli: rel, gitCommit: override, asserted: true };
  let dir = dirname(cli);
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(join(dir, ".git"))) {
      const head = spawnSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" });
      const status = spawnSync("git", ["-C", dir, "status", "--porcelain", "--untracked-files=no", "--", "src"], { encoding: "utf8" });
      if (head.status === 0) return { cli: rel, gitCommit: head.stdout.trim(), dirty: status.stdout.trim() !== "" };
      break;
    }
    dir = dirname(dir);
  }
  return { cli: rel };
}

/**
 * Write the table and its Markdown twin. A red table never replaces a table that is a
 * bar (green or baseline): a red rerun on the same day and commit as a committed green
 * table goes to `<stem>-red` instead, and says so.
 */
function writeOutputs(base: string, table: GateTable, manifest: GateManifest): void {
  let stem = base.endsWith(".json") ? base.slice(0, -5) : base;
  if (table.gate?.verdict === "red" && existsSync(`${stem}.json`)) {
    let existing: GateTable | undefined;
    try {
      existing = readTable(`${stem}.json`);
    } catch {
      existing = undefined;
    }
    if (existing && isGreenTable(existing)) {
      process.stderr.write(`${stem}.json holds a ${existing.gate?.verdict} table; not overwriting it with a red one\n`);
      stem = `${stem}-red`;
    }
  }
  mkdirSync(dirname(resolve(stem)), { recursive: true });
  writeFileSync(`${stem}.json`, `${JSON.stringify(table, null, 2)}\n`);
  writeFileSync(`${stem}.md`, renderMarkdown(table, manifest));
  process.stderr.write(`wrote ${stem}.json and ${stem}.md\n`);
}

/** Repository-relative inside the repository, absolute outside it. */
function displayPath(path: string): string {
  const rel = relative(root, path);
  return rel && !rel.startsWith("..") ? rel : path;
}

/**
 * The table to compare with. `--require-baseline` (CI passes it) makes "no baseline" an
 * environment error, so a deleted or renamed results directory can never pass as a
 * first-bar run.
 */
function resolveBaseline(argv: string[]): { path: string; table: GateTable } | undefined {
  const raw = flag(argv, "--baseline");
  const required = argv.includes("--require-baseline");
  if (raw === "none") {
    if (required) throw new UsageError("--baseline none contradicts --require-baseline");
    return undefined;
  }
  if (raw) return { path: displayPath(resolve(raw)), table: readTable(resolve(raw)) };
  const found = latestGreen(resolve(RESULTS_DIR), root);
  if (!found && required) throw new UsageError(`no committed green full table under ${RESULTS_DIR} to compare with (--require-baseline)`);
  return found;
}

function compareOptions(argv: string[], againstPath: string | undefined): CompareOptions {
  const max = flag(argv, "--max-uncompared");
  const accept = flag(argv, "--accept");
  return {
    ...(againstPath ? { againstPath } : {}),
    ...(max !== undefined ? { maxUncompared: numberFlagOrZero(argv, "--max-uncompared", 0) } : {}),
    ...(accept ? { accept: accept.split(",").map((id) => id.trim()).filter(Boolean) } : {}),
  };
}

function finishTable(table: GateTable, argv: string[], manifest: GateManifest, outBase: string): number {
  const baseline = resolveBaseline(argv);
  table.gate = compareTables(table, baseline?.table, compareOptions(argv, baseline?.path));
  writeOutputs(outBase, table, manifest);
  process.stdout.write(renderVerdict(table));
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) writeFileSync(summaryPath, renderMarkdown(table, manifest), { flag: "a" });
  return table.gate.verdict === "red" ? 1 : 0;
}

function buildTable(
  results: SpecResult[],
  context: { manifest: GateManifest; manifestSha256: string; selection: GateTable["selection"]; subject: GateTable["subject"]; runner: GateTable["runner"] },
): GateTable {
  return {
    format: 1,
    kind: "lockstep.corpus-gate.table",
    date: context.runner.startedAt.slice(0, 10),
    corpus: {
      version: context.manifest.version,
      manifestSha256: context.manifestSha256,
      size: context.manifest.specs.length,
      ids: context.manifest.specs.map((spec) => spec.id),
      smoke: context.manifest.specs.filter((spec) => spec.smoke).map((spec) => spec.id),
    },
    selection: context.selection,
    subject: context.subject,
    runner: context.runner,
    results,
    summary: summarize(results),
  };
}

async function commandRun(argv: string[]): Promise<number> {
  const manifestPath = resolve(flag(argv, "--manifest") ?? DEFAULT_MANIFEST);
  const { manifest, sha256 } = loadManifest(manifestPath);
  const onlyRaw = flag(argv, "--only");
  const shardRaw = flag(argv, "--shard");
  const { specs, selection } = select(manifest, {
    smoke: argv.includes("--smoke"),
    ...(onlyRaw !== undefined ? { only: onlyRaw.split(",").map((id) => id.trim()).filter(Boolean) } : {}),
    ...(shardRaw !== undefined ? { shard: parseShard(shardRaw) } : {}),
  });
  const tools = toolchain(argv);
  const jobs = Math.floor(numberFlag(argv, "--jobs", 4));
  const budgetSeconds = numberFlag(argv, "--budget-minutes", 90) * 60;
  const checkLimit = Math.floor(numberFlag(argv, "--check-limit", 5));
  const cacheDir = resolve(flag(argv, "--cache") ?? defaultCache());
  const workDir = resolve(flag(argv, "--work") ?? join(tmpdir(), `lockstep-corpus-gate-${process.pid}`));
  const subject = subjectOf(tools.cli, flag(argv, "--subject-commit"));
  const timeoutScale = numberFlag(argv, "--timeout-scale", 1);
  const startedAt = new Date().toISOString();
  await preflightPython(tools, workDir);
  process.stderr.write(`corpus gate: ${specs.length} specs (${selection.mode}), ${jobs} jobs, budget ${budgetSeconds / 60} min, cli ${subject.cli}\n`);
  const started = Date.now();
  const results = await runCorpus(specs, {
    toolchain: tools,
    cacheDir,
    workDir,
    jobs,
    budgetSeconds,
    checkLimit,
    timeoutScale,
    keep: argv.includes("--keep"),
    log: (line) => process.stderr.write(`${line}\n`),
  });
  const table = buildTable(results, {
    manifest,
    manifestSha256: sha256,
    selection,
    subject,
    runner: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      jobs,
      budgetSeconds,
      checkLimit,
      timeoutScale,
      ci: process.env.GITHUB_ACTIONS === "true",
      startedAt,
      wallSeconds: Math.round((Date.now() - started) / 100) / 10,
    },
  });
  const short = subject.gitCommit?.slice(0, 7) ?? "nocommit";
  const fallback = selection.mode === "full" ? join(RESULTS_DIR, `${table.date}-${short}`) : join(workDir, `${selection.mode}-${table.date}-${short}`);
  return finishTable(table, argv, manifest, flag(argv, "--out") ?? fallback);
}

function commandCompare(argv: string[]): number {
  const [path] = positionalArgs(argv, OPTIONS.compare.valued);
  if (!path) throw new UsageError("compare needs a table path");
  const table = readTable(resolve(path));
  const baseline = resolveBaseline(argv);
  table.gate = compareTables(table, baseline?.table, compareOptions(argv, baseline?.path));
  if (argv.includes("--write")) {
    const manifest = loadManifest(resolve(DEFAULT_MANIFEST)).manifest;
    writeOutputs(resolve(path), table, manifest);
  }
  process.stdout.write(renderVerdict(table));
  return table.gate.verdict === "red" ? 1 : 0;
}

/**
 * Merge shard tables into one full table. A spec no shard reported is recorded as
 * unmeasured ("missing"), so a lost shard turns the gate red instead of shrinking it.
 */
function commandMerge(argv: string[]): number {
  const paths = positionalArgs(argv, OPTIONS.merge.valued);
  const out = flag(argv, "--out");
  if (!paths.length || !out) throw new UsageError("merge needs shard tables and --out");
  const { manifest, sha256 } = loadManifest(resolve(flag(argv, "--manifest") ?? DEFAULT_MANIFEST));
  const shards = paths.map((path) => readTable(resolve(path)));
  for (const shard of shards) {
    if (shard.corpus.manifestSha256 !== sha256) throw new Error("a shard ran against a different manifest");
    if (shard.subject.gitCommit !== shards[0]?.subject.gitCommit) throw new Error("shards ran different commits");
  }
  const byId = new Map<string, SpecResult>();
  for (const shard of shards) for (const result of shard.results) byId.set(result.id, result);
  const results = manifest.specs.map((spec) => byId.get(spec.id) ?? unmeasured(spec, "missing"));
  const first = shards[0] as GateTable;
  const table = buildTable(results, {
    manifest,
    manifestSha256: sha256,
    selection: { mode: "full", ids: results.map((r) => r.id) },
    subject: first.subject,
    runner: {
      ...first.runner,
      startedAt: shards.map((s) => s.runner.startedAt).sort()[0] as string,
      wallSeconds: Math.max(...shards.map((s) => s.runner.wallSeconds)),
    },
  });
  return finishTable(table, argv, manifest, out);
}

/**
 * Put the selected specs into the cache without running anything. It reports every
 * input it could not materialize and still exits 0, so CI can save a cache that holds
 * everything that did fetch; the run then records the rest as input failures.
 */
async function commandFetch(argv: string[]): Promise<number> {
  const { manifest } = loadManifest(resolve(flag(argv, "--manifest") ?? DEFAULT_MANIFEST));
  const onlyRaw = flag(argv, "--only");
  const { specs } = select(manifest, {
    smoke: argv.includes("--smoke"),
    ...(onlyRaw !== undefined ? { only: onlyRaw.split(",").map((id) => id.trim()).filter(Boolean) } : {}),
  });
  const cacheDir = resolve(flag(argv, "--cache") ?? defaultCache());
  let cached = 0;
  let fetched = 0;
  const failed: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < specs.length) {
      const entry = specs[next] as (typeof specs)[number];
      next += 1;
      const outcome = await materialize(entry, cacheDir);
      if (!outcome.ok) {
        failed.push(entry.id);
        process.stderr.write(`not materialized: ${entry.id}: ${outcome.class}: ${outcome.detail}\n`);
      } else if (outcome.cached) cached += 1;
      else fetched += 1;
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  process.stdout.write(`${specs.length} specs: ${cached} already cached, ${fetched} fetched, ${failed.length} unavailable${failed.length ? ` (${failed.join(", ")})` : ""}\n`);
  return 0;
}

async function commandPin(argv: string[]): Promise<number> {
  const candidatesPath = resolve(flag(argv, "--candidates") ?? DEFAULT_CANDIDATES);
  const manifestPath = resolve(flag(argv, "--manifest") ?? DEFAULT_MANIFEST);
  const candidates = parseCandidates(JSON.parse(readFileSync(candidatesPath, "utf8")), candidatesPath);
  const previous = existsSync(manifestPath) ? parseManifest(JSON.parse(readFileSync(manifestPath, "utf8")), manifestPath) : undefined;
  const version = flag(argv, "--version") ?? previous?.version ?? new Date().toISOString().slice(0, 10);
  const limitRaw = flag(argv, "--limit");
  const repinRaw = flag(argv, "--repin");
  const { manifest, failures } = await pinCandidates(candidates, {
    cacheDir: resolve(flag(argv, "--cache") ?? defaultCache()),
    version,
    ...(argv.includes("--archive") ? { archive: true } : {}),
    ...(repinRaw ? { repin: repinRaw.split(",").map((id) => id.trim()).filter(Boolean) } : {}),
    ...(limitRaw ? { limit: Number(limitRaw) } : {}),
    ...(previous ? { previous } : {}),
  });
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  for (const failure of failures) process.stderr.write(`not pinned: ${failure.id}: ${failure.reason}\n`);
  const count = (pin: string) => manifest.specs.filter((spec) => spec.pin === pin).length;
  process.stdout.write(
    `pinned ${manifest.specs.length} specs (${count("commit")} by commit, ${count("archive")} by archive capture, ${count("content")} by content hash only), ${failures.length} candidates failed\n`,
  );
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command !== undefined && Object.hasOwn(OPTIONS, command)) checkArgs(command as Command, rest);
    if (command === "run") return await commandRun(rest);
    if (command === "compare") return commandCompare(rest);
    if (command === "merge") return commandMerge(rest);
    if (command === "pin") return await commandPin(rest);
    if (command === "fetch") return await commandFetch(rest);
    process.stdout.write(USAGE);
    return command === undefined || command === "help" || command === "--help" ? 0 : 2;
  } catch (error) {
    process.stderr.write(`corpus gate: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
}
