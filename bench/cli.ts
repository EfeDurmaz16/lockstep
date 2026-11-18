#!/usr/bin/env node
// bench: the private instrument that grades Lockstep (design-pr1.md 4.7). Run `pnpm build:bench` first.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadEnv } from "../src/env.js";
import { CannotJudgeError, EXIT } from "../src/exit-policy.js";
import type { Tier } from "./core/criterion.js";
import { guardDiff } from "./core/guard.js";
import { appendLedger, genesisLine, latestRun, ledgerPath, ratchet, readLedger, type LedgerEntry } from "./core/ledger.js";
import { kernelLint } from "./core/lint.js";
import { benchEnv } from "./core/paths.js";
import { formatLint, formatScorecard, formatSelftest } from "./core/report.js";
import { runBench, type RunPlan, type RunResult } from "./core/runner.js";
import { selftest } from "./core/selftest.js";
import { isArea, VERDICT_STATUSES, type Area, type CriterionId, type OwnerPr, type VerdictStatus } from "./core/types.js";
import { runLab } from "./lab/commands.js";
import { toolScoreLike, truthCommand, TRUTH_USAGE } from "./truth/command.js";
import { runTruth } from "./truth/run.js";

const USAGE = `pnpm bench <command>   (run pnpm build:bench first)

  stage [run flags]                  run --tier stage
  merge [run flags]                  run --tier merge
  run --tier stage|merge|nightly     run criteria and facts, print the scorecard
      [--owner N] [--area a]... [--id area/ROW]... [--lockstep dist/src/cli.js]
      [--jobs n] [--no-facts] [--rows] [--json] [--record]
  grade --area a [--tier t]          one area's grade with every row
  score [--json] [--rows]            the scorecard of the last run in the cache
  selftest [--area a]... [--id x]... [--no-green]
                                     every machine criterion red on each red fixture
  guard --base <ref> [--head <ref>] [--pr N]
                                     reject a diff that changes the product and the stick
  lint                               kernel lint: one of each, imports, cli.ts size, lab in dist
  ledger verify|show|accept --row id --from s --to s --why text --by name
${TRUTH_USAGE}
  lab <command> [args]               lab instruments moved out of the lockstep CLI (pnpm bench lab help)

Environment: BENCH_CACHE (default <repo>/.bench-cache).
`;

class UsageError extends Error {}
/** Bench cannot run (no build, no ledger, no previous run): exit 2. */
class CannotRun extends Error {}

function values(argv: readonly string[], flag: string): string[] {
  const out: string[] = [];
  argv.forEach((arg, index) => {
    if (arg === flag && argv[index + 1] !== undefined) out.push(argv[index + 1]!);
    else if (arg.startsWith(`${flag}=`)) out.push(arg.slice(flag.length + 1));
  });
  return out;
}
const value = (argv: readonly string[], flag: string): string | undefined => values(argv, flag).at(-1);
const has = (argv: readonly string[], flag: string): boolean => argv.includes(flag);

const VALUE_FLAGS = new Set(["--tier", "--owner", "--area", "--id", "--lockstep", "--jobs", "--base", "--head", "--pr", "--row", "--from", "--to", "--why", "--by", "--dataset"]);
function rejectUnknown(argv: readonly string[], allowed: readonly string[]): void {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (!arg.startsWith("--")) continue;
    const name = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
    if (!allowed.includes(name)) throw new UsageError(`unknown flag ${name}`);
    if (VALUE_FLAGS.has(name) && !arg.includes("=")) index += 1;
  }
}

function tierOf(text: string | undefined, fallback: Tier): Tier {
  const tier = text ?? fallback;
  if (tier !== "stage" && tier !== "merge" && tier !== "nightly") throw new UsageError(`--tier must be stage, merge or nightly, not ${tier}`);
  return tier;
}
function ownerOf(text: string | undefined): OwnerPr | undefined {
  if (text === undefined) return undefined;
  const owner = Number(text);
  if (!Number.isInteger(owner) || owner < 1 || owner > 10) throw new UsageError(`--owner and --pr take a PR number from 1 to 10, not ${text}`);
  return owner as OwnerPr;
}
function areasOf(argv: readonly string[]): Area[] | undefined {
  const areas = values(argv, "--area");
  for (const area of areas) if (!isArea(area)) throw new UsageError(`unknown area ${area}`);
  return areas.length ? (areas as Area[]) : undefined;
}

const RUN_FLAGS = ["--tier", "--owner", "--area", "--id", "--lockstep", "--jobs", "--no-facts", "--rows", "--json", "--record"];

async function run(argv: readonly string[], tier?: Tier): Promise<number> {
  rejectUnknown(argv, tier ? RUN_FLAGS.filter((flag) => flag !== "--tier") : RUN_FLAGS);
  const ids = values(argv, "--id") as CriterionId[];
  const areas = areasOf(argv);
  const owner = ownerOf(value(argv, "--owner"));
  const plan: RunPlan = {
    tier: tierOf(tier ?? value(argv, "--tier"), "stage"),
    ...(areas ? { areas } : {}),
    ...(ids.length ? { ids } : {}),
    ...(owner !== undefined ? { owner } : {}),
    includeFacts: !has(argv, "--no-facts"),
    includeJourneys: false,
    includeTruth: false,
    includePerf: false,
  };
  const jobs = value(argv, "--jobs");
  const lockstep = value(argv, "--lockstep");
  const env = benchEnv({ ...(lockstep ? { lockstepCli: lockstep } : {}), ...(jobs ? { jobs: Number(jobs) } : {}) });
  if (!existsSync(env.lockstepCli)) throw new CannotRun(`no Lockstep build at ${env.lockstepCli}: run pnpm build`);
  const result = await runBench(plan, env, { log: (line) => process.stderr.write(`${line}\n`) });
  // Truth in recorded mode is part of the merge and nightly tiers (design 7.5): its scores go into
  // the run, and from there into the ledger entry when --record is given.
  if (plan.tier !== "stage") {
    const truth = await runTruth("all", env, "recorded");
    result.tools = truth.scores.map(toolScoreLike);
    process.stderr.write(`truth: ${truth.scores.length} tool scores on corpus ${truth.corpusHash.slice(0, 12)}\n`);
  }
  process.stdout.write(has(argv, "--json") ? `${JSON.stringify(result, null, 2)}\n` : formatScorecard(result, { rows: has(argv, "--rows") }));
  let exit = 0;
  if (!result.budget.ok) {
    process.stderr.write(`tier ${plan.tier} took ${(result.wallMs / 1000).toFixed(1)} s, over its ${(result.budget.limitMs / 1000).toFixed(0)} s budget\n`);
    exit = 1;
  }
  if (result.facts.some((fact) => !fact.ok)) exit = 1;
  if (has(argv, "--record")) exit = Math.max(exit, record(result));
  return exit;
}

function record(result: RunResult): number {
  if (result.tier === "stage") {
    process.stderr.write("--record writes run entries for the merge and nightly tiers only\n");
    return 2;
  }
  if (result.plan.ids || result.plan.owner !== undefined || result.plan.areas) {
    process.stderr.write("--record needs a full plan (no --id, --owner or --area)\n");
    return 2;
  }
  const entries = readLedger();
  const previous = latestRun(entries, result.tier);
  const check = ratchet(previous, result, entries);
  if (check.incomparable.length) process.stderr.write(`ratchet: hashes changed since the last ${result.tier} run (${check.incomparable.join(", ")}); every changed criterion needs a criterion-change entry\n`);
  for (const regression of check.regressions) process.stderr.write(`ratchet: ${regression.row} ${regression.from} -> ${regression.to}${regression.accepted ? " (accepted)" : ""}\n`);
  if (!check.ok) {
    process.stderr.write("ratchet: unaccepted regressions; nothing recorded\n");
    return 1;
  }
  const entry = appendLedger({
    kind: "run",
    at: new Date().toISOString(),
    commit: result.commit,
    tier: result.tier,
    hashes: result.hashes,
    areas: result.areas.map((area) => ({ area: area.area, score: Number(area.score.toFixed(4)), buyerFirst: [area.buyerFirst.pass, area.buyerFirst.applicable], grade: area.grade, perRow: area.perRow })),
    tools: result.tools,
    perf: result.perf,
    wallMs: result.wallMs,
  });
  process.stderr.write(`recorded run entry ${entry.seq} in ${ledgerPath()}\n`);
  return 0;
}

function cacheResult(): RunResult {
  const env = benchEnv();
  const path = join(env.cacheDir, "last-run.json");
  if (!existsSync(path)) throw new CannotRun(`no run in ${env.cacheDir}: run pnpm bench stage first`);
  return JSON.parse(readFileSync(path, "utf8")) as RunResult;
}

async function grade(argv: readonly string[]): Promise<number> {
  rejectUnknown(argv, ["--area", "--tier", "--lockstep", "--jobs", "--json"]);
  const areas = areasOf(argv);
  if (!areas || areas.length !== 1) throw new UsageError("grade takes exactly one --area");
  const rest = argv.filter((arg, index) => arg !== "--tier" && argv[index - 1] !== "--tier" && !arg.startsWith("--tier="));
  return run([...rest, "--rows", "--no-facts"], tierOf(value(argv, "--tier"), "stage"));
}

async function selftestCommand(argv: readonly string[]): Promise<number> {
  rejectUnknown(argv, ["--area", "--id", "--no-green", "--json", "--lockstep"]);
  const ids = values(argv, "--id") as CriterionId[];
  const lockstep = value(argv, "--lockstep");
  const env = benchEnv(lockstep ? { lockstepCli: lockstep } : {});
  const areas = areasOf(argv);
  const result = await selftest(ids.length ? ids : "all", env, { ...(areas ? { areas } : {}), greenCheck: !has(argv, "--no-green"), log: (line) => process.stderr.write(`${line}\n`) });
  process.stdout.write(has(argv, "--json") ? `${JSON.stringify(result, null, 2)}\n` : formatSelftest(result));
  return result.ok ? 0 : 1;
}

function guard(argv: readonly string[]): number {
  rejectUnknown(argv, ["--base", "--head", "--pr"]);
  const base = value(argv, "--base");
  if (!base) throw new UsageError("guard needs --base <ref>");
  const pr = ownerOf(value(argv, "--pr"));
  const result = guardDiff({ base, head: value(argv, "--head") ?? "HEAD", repoRoot: benchEnv().repoRoot, ...(pr !== undefined ? { pr } : {}) });
  process.stdout.write(result.ok ? "bench guard: ok\n" : `bench guard: rejected\n${result.reasons.map((reason) => `  ${reason}`).join("\n")}\n`);
  return result.ok ? 0 : 1;
}

function ledger(argv: readonly string[]): number {
  const [sub, ...rest] = argv;
  if (sub === "verify") {
    const entries = readLedger();
    if (entries.length === 0) throw new CannotRun(`no ledger at ${ledgerPath()}`);
    process.stdout.write(`bench ledger: ${entries.length} entries, chain verified\n`);
    return 0;
  }
  if (sub === "show") {
    for (const entry of readLedger()) process.stdout.write(`${summarize(entry)}\n`);
    return 0;
  }
  if (sub === "genesis") {
    const path = ledgerPath();
    if (existsSync(path)) throw new UsageError(`${path} exists; the genesis entry is written once`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, genesisLine(benchEnv().commit, new Date().toISOString(), rest.join(" ") || "bench ledger genesis"));
    process.stdout.write(`wrote the genesis entry to ${path}\n`);
    return 0;
  }
  if (sub === "accept") {
    rejectUnknown(rest, ["--row", "--from", "--to", "--why", "--by"]);
    const row = value(rest, "--row") as CriterionId | undefined;
    const from = value(rest, "--from") as VerdictStatus | undefined;
    const to = value(rest, "--to") as VerdictStatus | undefined;
    const why = value(rest, "--why");
    const by = value(rest, "--by");
    if (!row || !from || !to || !why || !by) throw new UsageError("ledger accept needs --row, --from, --to, --why and --by");
    if (!VERDICT_STATUSES.includes(from) || !VERDICT_STATUSES.includes(to)) throw new UsageError("--from and --to take a verdict status");
    const entry = appendLedger({ kind: "accept", at: new Date().toISOString(), commit: benchEnv().commit, row, from, to, why, by });
    process.stdout.write(`${summarize(entry)}\n`);
    return 0;
  }
  throw new UsageError("ledger takes verify, show, genesis or accept");
}

function summarize(entry: LedgerEntry): string {
  const head = `${String(entry.seq).padStart(4)} ${entry.at} ${entry.kind.padEnd(16)} ${entry.commit.slice(0, 9)}`;
  switch (entry.kind) {
    case "run":
      return `${head} ${entry.tier} ${entry.areas.map((area) => `${area.area}=${area.grade}`).join(" ")}`;
    case "accept":
      return `${head} ${entry.row} ${entry.from} -> ${entry.to} by ${entry.by}: ${entry.why}`;
    case "genesis":
      return `${head} ${entry.note}`;
    default:
      return `${head} ${"row" in entry ? entry.row : ""}`;
  }
}

async function main(): Promise<number> {
  // `pnpm bench lab help | head` closes the pipe early: stop quietly, as the lockstep CLI does.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
    process.exit(typeof process.exitCode === "number" ? process.exitCode : EXIT.cannotJudge);
  });
  loadEnv();
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "lab":
      await runLab(rest);
      return typeof process.exitCode === "number" ? process.exitCode : 0;
    case "run":
      return run(rest);
    case "stage":
      return run(rest, "stage");
    case "merge":
      return run(rest, "merge");
    case "grade":
      return grade(rest);
    case "score": {
      rejectUnknown(rest, ["--json", "--rows"]);
      const result = cacheResult();
      process.stdout.write(has(rest, "--json") ? `${JSON.stringify(result, null, 2)}\n` : formatScorecard(result, { rows: has(rest, "--rows") }));
      return 0;
    }
    case "selftest":
      return selftestCommand(rest);
    case "guard":
      return guard(rest);
    case "lint": {
      rejectUnknown(rest, []);
      const result = kernelLint(benchEnv().repoRoot);
      process.stdout.write(formatLint(result));
      return result.ok ? 0 : 1;
    }
    case "ledger":
      return ledger(rest);
    case "truth": {
      rejectUnknown(rest, ["--dataset", "--live", "--export", "--json", "--lock", "--verify", "--lockstep"]);
      const lockstep = value(rest, "--lockstep");
      const env = benchEnv(lockstep ? { lockstepCli: lockstep } : {});
      if (has(rest, "--live") && !existsSync(env.lockstepCli)) throw new CannotRun(`no Lockstep build at ${env.lockstepCli}: run pnpm build`);
      return truthCommand(
        { datasets: values(rest, "--dataset"), live: has(rest, "--live"), export: has(rest, "--export"), json: has(rest, "--json"), lock: has(rest, "--lock"), verify: has(rest, "--verify") },
        env,
        (text) => process.stdout.write(text),
        (text) => process.stderr.write(text),
      );
    }
    case undefined:
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(USAGE);
      return 0;
    default:
      process.stderr.write(`unknown bench command ${command}\n\n${USAGE}`);
      return 2;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
    process.exit(error instanceof UsageError || error instanceof CannotRun ? 2 : error instanceof CannotJudgeError ? error.exitCode : EXIT.cannotJudge);
  },
);
