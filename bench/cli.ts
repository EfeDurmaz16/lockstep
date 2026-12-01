#!/usr/bin/env node
// bench: the private instrument that grades Lockstep (design-pr1.md 4.7). Run `pnpm build:bench` first.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadEnv } from "../src/env.js";
import { CannotJudgeError, EXIT } from "../src/exit-policy.js";
import type { Tier } from "./core/criterion.js";
import { criterionChangesSince, guardDiff, stickChangesSince } from "./core/guard.js";
import { globMatch } from "./core/mutation.js";
import { appendLedger, genesisLine, isFounderBy, latestRun, ledgerPath, ratchet, readLedger, stageRegressions, type LedgerEntry } from "./core/ledger.js";
import { kernelLint } from "./core/lint.js";
import { benchEnv, prFromBranch } from "./core/paths.js";
import { recordRefusal } from "./core/record.js";
import { formatLint, formatScorecard, formatSelftest } from "./core/report.js";
import { ledgerShapes, runBench, type RunPlan, type RunResult, stickHashes } from "./core/runner.js";
import { controlInputHashes } from "./core/reference.js";
import { selftest } from "./core/selftest.js";
import { loadTiers } from "./core/tiers.js";
import { isArea, VERDICT_STATUSES, type Area, type CriterionId, type OwnerPr, type VerdictStatus } from "./core/types.js";
import { runLab } from "./lab/commands.js";
import { toolScoreLike, truthCommand, TRUTH_USAGE } from "./truth/command.js";
import { runTruth } from "./truth/run.js";
import { compareRun, formatCalibration, allAreas, runFile, type CalibrationResult } from "./calibrate/compare.js";
import { writeReference } from "./calibrate/control.js";
import { controlPasses, formatExemplars, runExemplars } from "./calibrate/exemplars.js";
import { loadSettlements, settlementFor } from "./calibrate/settle.js";
import { JOURNEYS, journeyById } from "./journeys/defs.js";
import { runJourneys } from "./journeys/run.js";
import type { JourneyResult } from "./journeys/types.js";
import { BLIND_USAGE, blindBuild, blindIngest } from "./blind/command.js";
import { formatPerf, loadBudgets, runPerf } from "./perf/budget.js";
import { buildCommit } from "./train/build.js";
import { formatReplay, REPLAY_CASES, replay } from "./train/replay.js";

const USAGE = `pnpm bench <command>   (run pnpm build:bench first)

  stage [run flags]                  run --tier stage
  merge [run flags]                  run --tier merge
  run --tier stage|merge|nightly     run criteria and facts, print the scorecard
      [--owner N] [--area a]... [--id area/ROW]... [--kit spec-id]... [--lockstep dist/src/cli.js] [--pr N]
      [--jobs n] [--no-facts] [--no-journeys] [--no-perf] [--rows] [--json] [--record]
                                     --pr defaults to the PR of the branch name (c2-NN-...); unknown
                                     fails perf rule 2 closed. --record needs a clean tree, the
                                     repo's own fresh build, a full plan and every subject resolved.
  grade --area a [--tier t]          one area's grade with every row
  score [--json] [--rows]            the scorecard of the last run in the cache
  selftest [--area a]... [--id x]... [--no-green]
                                     every machine criterion red on each red fixture
  guard --base <ref> [--head <ref>] [--pr N]
                                     reject a diff that changes the product and the stick
  lint                               kernel lint: one of each, imports, cli.ts size, lab in dist
  ledger verify|show|accept --row id --from s --to s --why text --by name
  ledger stick-change --base <ref> --why text --by name [--path glob]...
                                     record the measuring files changed since <ref> (before and after sha256)
  ledger criterion-change --base <ref> --why-file reasons.json --by name [--path glob]... [--commit sha]
                                     one entry per criterion call changed since <ref> with a higher version
                                     (reasons.json: {"<area>/<ROW>": "why"}; every changed row needs one)
  ledger settle --file settlements.json   one settlement entry per {row, exemplar, ruling, why}
  ledger annotate --about seq --note text --by name
${TRUTH_USAGE}
  journey [--id J01]... [--lockstep path] [--keep] [--json]
                                     the stranger journeys (J01 to J05) through the CLI under test
  replay [--case id]... [--keep] [--head] [--json]
                                     the three campaign-1 contradictions at the commits that caused them
  perf [--budget id]... [--base ref] [--anchor ref] [--tier merge|nightly] [--rounds n] [--pr N] [--json]
                                     paired A/B time and memory against the stacked head and anchor fa44b9b
  calibrate [--area a]... [--tier merge|stage] [--run file] [--json] [--write]
                                     agreement of the last run with the 15 regrade reports
${BLIND_USAGE}
  exemplars [--id x]... [--tier t] [--json] [--write]
                                     the gold control: the same criteria on pinned published SDKs.
                                     Exit 0 when, for every exemplar, each below-pass row has a current
                                     ruling (none open, stale or unruled) and instrument-gap rows are at
                                     most 10% of its applicable rows. --write stores the scores as the
                                     reference lines of grade (bench/data/exemplars/reference.json)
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

const VALUE_FLAGS = new Set(["--tier", "--owner", "--area", "--id", "--kit", "--lockstep", "--jobs", "--base", "--head", "--pr", "--row", "--from", "--to", "--why", "--by", "--dataset", "--case", "--budget", "--anchor", "--rounds", "--run", "--about", "--note", "--path", "--why-file", "--commit", "--file", "--exemplar", "--out", "--result", "--key"]);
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

const RUN_FLAGS = ["--tier", "--owner", "--area", "--id", "--kit", "--lockstep", "--jobs", "--pr", "--no-facts", "--no-journeys", "--no-perf", "--rows", "--json", "--record"];

/** The PR a run judges: --pr, else the branch name, else "unknown" (perf rule 2 then fails closed). */
function prOf(argv: readonly string[], root: string): OwnerPr | "unknown" {
  const given = ownerOf(value(argv, "--pr"));
  if (given !== undefined) return given;
  const branch = prFromBranch(root);
  return branch !== undefined ? (branch as OwnerPr) : "unknown";
}

async function run(argv: readonly string[], tier?: Tier): Promise<number> {
  rejectUnknown(argv, tier ? RUN_FLAGS.filter((flag) => flag !== "--tier") : RUN_FLAGS);
  const ids = values(argv, "--id") as CriterionId[];
  const areas = areasOf(argv);
  const owner = ownerOf(value(argv, "--owner"));
  // --kit replaces the tier's kit set of every surface area: for a calibration run on the kits a
  // regrade report graded (Adyen, Sentry, GitHub). Such a run is never recorded.
  const kits = values(argv, "--kit");
  const plan: RunPlan = {
    tier: tierOf(tier ?? value(argv, "--tier"), "stage"),
    ...(areas ? { areas } : {}),
    ...(kits.length ? { subjects: kits.map((specId) => ({ kind: "kit" as const, specId })) } : {}),
    ...(ids.length ? { ids } : {}),
    ...(owner !== undefined ? { owner } : {}),
    includeFacts: !has(argv, "--no-facts"),
    includeJourneys: !has(argv, "--no-journeys"),
    includeTruth: false,
    includePerf: !has(argv, "--no-perf"),
  };
  const jobs = value(argv, "--jobs");
  const lockstep = value(argv, "--lockstep");
  const env = benchEnv({ ...(lockstep ? { lockstepCli: lockstep } : {}), ...(jobs ? { jobs: Number(jobs) } : {}) });
  if (!existsSync(env.lockstepCli)) throw new CannotRun(`no Lockstep build at ${env.lockstepCli}: run pnpm build`);
  const pr = prOf(argv, env.repoRoot);
  const result = await runBench(plan, env, { log: (line) => process.stderr.write(`${line}\n`) });
  result.pr = pr;
  // Truth is part of the merge and nightly tiers: its scores go into the run, and from there into the
  // ledger entry when --record is given. Live mode: every data set whose input is on disk (or pinned
  // and fetched once) is re-run with the build under test: diff, bump, adapt, audit, the check
  // mutants and fleet on the pinned orgs (findings, known drift, release state) at merge; the
  // drift-matrix criteria DM-01, DM-02 and DM-04 to DM-09 re-measure their plants in this run and truth
  // reads them (bench/truth/tools/plants.ts), and the reviewed hand-SDK audit re-runs; check on the
  // false-red specs at merge but for the Whop spec (about 6 minutes), which is live at nightly. Recorded
  // only (outputs of 9338690, mode "recorded", which the ratchet skips): the oasdiff reference scores
  // and the published-against-generated plants.
  const extraStarted = performance.now();
  // Truth, journeys and perf run on full plans only: a --id, --owner, --area or --kit run is about criteria.
  const full = !result.plan.ids && result.plan.owner === undefined && !result.plan.areas && !result.plan.subjects;
  if (plan.tier !== "stage" && full) {
    const truth = await runTruth("all", env, "live", plan.tier, { verdicts: result.verdicts });
    result.tools = truth.scores.map(toolScoreLike);
    const live = truth.scores.filter((score) => score.mode === "live").length;
    process.stderr.write(`truth: ${truth.scores.length} tool scores on corpus ${truth.corpusHash.slice(0, 12)} (${live} live, ${truth.scores.length - live} from recorded outputs)\n`);
  }
  // Journeys (design 7.5: J01 and J05 at stage, J01 to J05 at merge) and perf (merge and nightly).
  const tierConfig = loadTiers(env.repoRoot)[plan.tier];
  if (full && plan.includeJourneys) {
    const journeys = tierConfig.journeys.map((id) => journeyById(id)).filter((journey): journey is NonNullable<typeof journey> => Boolean(journey));
    const results = await runJourneys(journeys, env, { log: (line) => process.stderr.write(`${line}\n`) });
    result.journeys = results.map(journeyLike);
    for (const journey of results) {
      process.stderr.write(`journey ${journey.journey} ${journey.status}: ${journey.note}\n`);
      result.budget.slowest.push({ what: `journey ${journey.journey}`, ms: journey.ms });
    }
  }
  if (full && plan.includePerf && tierConfig.perf) {
    const budgets = loadBudgets(env.repoRoot);
    const selected = budgets.budgets.filter((budget) => budget.tiers.includes(plan.tier));
    const [base, anchor] = await Promise.all([buildCommit(budgets.base, env), buildCommit(budgets.anchor, env)]);
    const perf = await runPerf(selected, { head: env.lockstepCli, ...(base.ok ? { base: base.cli } : {}), ...(anchor.ok ? { anchor: anchor.cli } : {}) }, env, { pr, log: (line) => process.stderr.write(`${line}\n`) });
    result.perf = perf.map((entry) => ({ budget: entry.budget, ok: entry.ok, note: entry.note, ...(entry.headVsBase ? { headVsBase: entry.headVsBase } : {}), ...(entry.headVsAnchor ? { headVsAnchor: entry.headVsAnchor } : {}) }));
    process.stderr.write(formatPerf(perf));
  }
  if (performance.now() - extraStarted > 1) {
    result.wallMs += Math.round(performance.now() - extraStarted);
    result.budget.ok = result.budget.limitMs === 0 || result.wallMs <= result.budget.limitMs;
    result.budget.slowest.sort((a, b) => b.ms - a.ms).splice(10);
    writeFileSync(join(env.cacheDir, "last-run.json"), `${JSON.stringify(result, null, 2)}\n`);
    writeFileSync(join(env.cacheDir, `last-run-${plan.tier}.json`), `${JSON.stringify(result, null, 2)}\n`);
  }
  process.stdout.write(has(argv, "--json") ? `${JSON.stringify(result, null, 2)}\n` : formatScorecard(result, { rows: has(argv, "--rows") }));
  let exit = 0;
  if (!result.budget.ok) {
    process.stderr.write(`tier ${plan.tier} took ${(result.wallMs / 1000).toFixed(1)} s, over its ${(result.budget.limitMs / 1000).toFixed(0)} s budget\n`);
    exit = 1;
  }
  if (result.facts.some((fact) => !fact.ok)) exit = 1;
  if (result.journeys.some((journey) => !journey.ok)) exit = 1;
  if (result.perf.some((entry) => !entry.ok)) exit = 1;
  // Against the last recorded run of this tier: a run that is not recorded still says what regressed.
  if (plan.tier !== "stage" && full) {
    const entries = readLedger();
    const check = ratchet(latestRun(entries, plan.tier), ratchetInput(result, env.repoRoot), entries);
    if (check.legacy !== undefined) process.stderr.write(`ratchet: run entry ${check.legacy} was recorded before F1 (no kit set, cells or versions); this run is compared with nothing and, recorded, starts the new baseline\n`);
    for (const problem of check.problems) process.stderr.write(`ratchet: ${problem}\n`);
    for (const regression of check.regressions) process.stderr.write(`ratchet: ${regression.row} ${regression.from} -> ${regression.to}${regression.accepted ? " (accepted)" : regression.unaccepted ? ` (unaccepted: ${regression.unaccepted})` : ""}\n`);
    if (!check.ok) exit = 1;
  }
  if (plan.tier === "stage" && full) {
    const red = stageRegressions(latestRun(readLedger(), "merge"), ledgerShapes(result, loadTiers(env.repoRoot).stage));
    for (const key of red) process.stderr.write(`ratchet: ${key} was true in the last recorded merge run and is false now\n`);
    if (red.length) exit = 1;
  }
  if (has(argv, "--record")) exit = Math.max(exit, record(result, env, lockstep !== undefined));
  return exit;
}

function ratchetInput(result: RunResult, root: string) {
  const tier = loadTiers(root)[result.tier];
  return { areas: result.areas, hashes: result.hashes, perf: result.perf, tools: result.tools, ...ledgerShapes(result, tier) };
}

function record(result: RunResult, env: { repoRoot: string; lockstepCli: string }, lockstepGiven: boolean): number {
  const refusal = recordRefusal(result, env, lockstepGiven);
  if (refusal) {
    process.stderr.write(`${refusal}; nothing recorded\n`);
    return 2;
  }
  const entries = readLedger();
  const previous = latestRun(entries, result.tier as "merge" | "nightly");
  const input = ratchetInput(result, env.repoRoot);
  const check = ratchet(previous, input, entries);
  if (!check.ok) {
    process.stderr.write("ratchet: unaccepted regressions or an unexplained instrument change; nothing recorded\n");
    return 1;
  }
  const entry = appendLedger({
    kind: "run",
    at: new Date().toISOString(),
    commit: result.commit,
    tier: result.tier as "merge" | "nightly",
    ...(result.pr !== undefined && result.pr !== "unknown" ? { pr: result.pr } : {}),
    hashes: result.hashes,
    areas: result.areas.map((area) => ({ area: area.area, score: Number(area.score.toFixed(4)), buyerFirst: [area.buyerFirst.pass, area.buyerFirst.applicable], grade: area.grade, perRow: area.perRow })),
    tools: result.tools,
    perf: result.perf,
    wallMs: result.wallMs,
    cells: input.cells,
    versions: input.versions,
    kitSet: input.kitSet,
    facts: input.facts,
    journeys: input.journeys,
    ...(result.references?.length ? { references: result.references.map((reference) => ({ area: reference.area, exemplar: reference.best.exemplar, version: reference.best.version, score: reference.best.score, control: reference.best.control })) } : {}),
  });
  process.stderr.write(`recorded run entry ${entry.seq} in ${ledgerPath()}\n`);
  return 0;
}

function journeyLike(journey: JourneyResult): RunResult["journeys"][number] {
  return { journey: journey.journey, ok: journey.ok, note: `${journey.status}: ${journey.note}`, ms: journey.ms };
}

async function journeyCommand(argv: readonly string[]): Promise<number> {
  rejectUnknown(argv, ["--id", "--lockstep", "--keep", "--json"]);
  const ids = values(argv, "--id");
  for (const id of ids) if (!journeyById(id)) throw new UsageError(`unknown journey ${id} (J01 to J05)`);
  const lockstep = value(argv, "--lockstep");
  const env = benchEnv(lockstep ? { lockstepCli: lockstep } : {});
  if (!existsSync(env.lockstepCli)) throw new CannotRun(`no Lockstep build at ${env.lockstepCli}: run pnpm build`);
  const journeys = ids.length ? ids.map((id) => journeyById(id)!) : [...JOURNEYS];
  const results = await runJourneys(journeys, env, { keep: has(argv, "--keep"), log: (line) => process.stderr.write(`${line}\n`) });
  if (has(argv, "--json")) process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
  else for (const result of results) process.stdout.write(`${result.status.toUpperCase().padEnd(7)} ${result.journey} (${(result.ms / 1000).toFixed(1)} s): ${result.note}\n`);
  return results.every((result) => result.ok) ? 0 : 1;
}

async function replayCommand(argv: readonly string[]): Promise<number> {
  rejectUnknown(argv, ["--case", "--keep", "--head", "--json"]);
  const ids = values(argv, "--case");
  for (const id of ids) if (!REPLAY_CASES.some((item) => item.id === id)) throw new UsageError(`unknown replay case ${id} (${REPLAY_CASES.map((item) => item.id).join(", ")})`);
  const env = benchEnv();
  const cases = REPLAY_CASES.filter((item) => !ids.length || ids.includes(item.id));
  const results = await replay(cases, env, { keep: has(argv, "--keep"), head: has(argv, "--head") && existsSync(env.lockstepCli), log: (line) => process.stderr.write(`${line}\n`) });
  writeFileSync(join(env.cacheDir, "last-replay.json"), `${JSON.stringify(results, null, 2)}\n`);
  process.stdout.write(has(argv, "--json") ? `${JSON.stringify(results, null, 2)}\n` : formatReplay(results));
  return results.every((result) => result.caught) ? 0 : 1;
}

async function perfCommand(argv: readonly string[]): Promise<number> {
  rejectUnknown(argv, ["--budget", "--base", "--anchor", "--tier", "--rounds", "--pr", "--json", "--lockstep"]);
  const lockstep = value(argv, "--lockstep");
  const env = benchEnv(lockstep ? { lockstepCli: lockstep } : {});
  if (!existsSync(env.lockstepCli)) throw new CannotRun(`no Lockstep build at ${env.lockstepCli}: run pnpm build`);
  const file = loadBudgets(env.repoRoot);
  const ids = values(argv, "--budget");
  const tier = value(argv, "--tier") ? tierOf(value(argv, "--tier"), "merge") : undefined;
  const budgets = file.budgets.filter((budget) => (ids.length ? ids.includes(budget.id) : tier ? budget.tiers.includes(tier) : true));
  if (budgets.length === 0) throw new UsageError("no perf budget selected");
  const baseRef = value(argv, "--base") ?? file.base;
  const anchorRef = value(argv, "--anchor") ?? file.anchor;
  const [base, anchor] = await Promise.all([buildCommit(baseRef, env), buildCommit(anchorRef, env)]);
  if (!base.ok) process.stderr.write(`base ${baseRef} does not build: ${base.logTail}\n`);
  if (!anchor.ok) process.stderr.write(`anchor ${anchorRef} does not build: ${anchor.logTail}\n`);
  const rounds = value(argv, "--rounds");
  const pr = prOf(argv, env.repoRoot);
  const results = await runPerf(budgets, { head: env.lockstepCli, ...(base.ok ? { base: base.cli } : {}), ...(anchor.ok ? { anchor: anchor.cli } : {}) }, env, {
    ...(rounds ? { rounds: Number(rounds) } : {}),
    pr,
    log: (line) => process.stderr.write(`${line}\n`),
  });
  process.stdout.write(has(argv, "--json") ? `${JSON.stringify(results, null, 2)}\n` : formatPerf(results));
  return results.every((result) => result.ok) ? 0 : 1;
}

function calibrateCommand(argv: readonly string[]): number {
  rejectUnknown(argv, ["--area", "--tier", "--run", "--json", "--write"]);
  const env = benchEnv();
  const path = value(argv, "--run") ?? runFile(env.cacheDir, tierOf(value(argv, "--tier"), "merge"));
  if (!existsSync(path)) throw new CannotRun(`no run at ${path}: run pnpm bench merge (or pass --run)`);
  const run = JSON.parse(readFileSync(path, "utf8")) as RunResult;
  const areas = areasOf(argv) ?? allAreas();
  const results = compareRun(run, areas, settlementFor(loadSettlements(env.repoRoot)), env.repoRoot);
  if (has(argv, "--write")) writeAgreement(results, run, path, env.repoRoot);
  process.stdout.write(has(argv, "--json") ? `${JSON.stringify(results, null, 2)}\n` : formatCalibration(results));
  const compared = results.filter((result) => result.compared > 0);
  return compared.every((result) => result.agreement >= 0.85 && result.disagreements.every((entry) => entry.settled)) ? 0 : 1;
}

/** bench/data/calibration/agreement.json: the per-area and per-row agreement of one recorded run. */
function writeAgreement(results: readonly CalibrationResult[], run: RunResult, path: string, root: string): void {
  const out = {
    schema: "bench.calibration-agreement/v1",
    run: { commit: run.commit, tier: run.tier, startedAt: run.startedAt, file: path.replace(/^.*\/(last-run[^/]*)$/, "$1") },
    bar: 0.85,
    areas: results.map((result) => ({
      area: result.area,
      cells: result.cells,
      compared: result.compared,
      agree: result.agree,
      agreement: result.compared ? Number(result.agreement.toFixed(4)) : null,
      notCompared: result.notCompared,
      benchUnknown: result.benchUnknown,
      perRow: result.perRow,
      disagreements: result.disagreements,
    })),
  };
  writeFileSync(join(root, "bench", "data", "calibration", "agreement.json"), `${JSON.stringify(out, null, 2)}\n`);
}

async function exemplarsCommand(argv: readonly string[]): Promise<number> {
  rejectUnknown(argv, ["--id", "--tier", "--json", "--jobs", "--write"]);
  const jobs = value(argv, "--jobs");
  const env = benchEnv(jobs ? { jobs: Number(jobs) } : {});
  const tier = tierOf(value(argv, "--tier"), "merge");
  // The reference line is the score on the whole rubric: a stage run leaves the merge rows unknown.
  if (has(argv, "--write") && tier === "stage") throw new UsageError("exemplars --write needs the merge or nightly tier: the reference line is the score on every row");
  const runs = await runExemplars(env, { ids: values(argv, "--id"), tier, log: (line) => process.stderr.write(`${line}\n`) });
  if (has(argv, "--write")) {
    const hashes = stickHashes(env.repoRoot);
    writeReference(runs, { commit: env.commit, dirty: env.dirty, at: new Date().toISOString(), tier, criteria: hashes.criteria, rubrics: hashes.rubrics, ...controlInputHashes(env.repoRoot) }, env.repoRoot);
  }
  process.stdout.write(has(argv, "--json") ? `${JSON.stringify(runs, null, 2)}\n` : formatExemplars(runs));
  // The control (calibrate/control.ts): every below-pass row ruled, instrument gaps within the ceiling.
  return controlPasses(runs) ? 0 : 1;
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
    const row = value(rest, "--row");
    const from = value(rest, "--from");
    const to = value(rest, "--to");
    const why = value(rest, "--why");
    const by = value(rest, "--by");
    if (!row || !from || !to || !why || !by) throw new UsageError("ledger accept needs --row, --from, --to, --why and --by");
    // A row or a cell takes verdict statuses; facts, journeys, perf and tool keys take what the ratchet printed.
    const keyed = /^(fact|journey|perf|tool):|^kit-set$/.test(row);
    if (!keyed && (!VERDICT_STATUSES.includes(from as VerdictStatus) || !VERDICT_STATUSES.includes(to as VerdictStatus))) throw new UsageError("--from and --to take a verdict status");
    const entry = appendLedger({ kind: "accept", at: new Date().toISOString(), commit: benchEnv().commit, row, from, to, why, by });
    process.stdout.write(`${summarize(entry)}\n`);
    if (!isFounderBy(by)) process.stderr.write(`recorded, but by ${JSON.stringify(by)} is not a founder accept: the ratchet does not count it\n`);
    return 0;
  }
  if (sub === "stick-change") {
    rejectUnknown(rest, ["--base", "--why", "--by", "--path"]);
    const base = value(rest, "--base");
    const why = value(rest, "--why");
    const by = value(rest, "--by");
    if (!base || !why || !by) throw new UsageError("ledger stick-change needs --base, --why and --by");
    const root = benchEnv().repoRoot;
    const globs = values(rest, "--path");
    const files = stickChangesSince(root, base, (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined)).filter((file) => !globs.length || globs.some((glob) => globMatch(glob, file.path)));
    if (files.length === 0) {
      process.stdout.write(`no measuring file changed since ${base} that needs a stick-change entry\n`);
      return 0;
    }
    const entry = appendLedger({ kind: "stick-change", at: new Date().toISOString(), commit: benchEnv().commit, files, why, by });
    process.stdout.write(`${summarize(entry)}\n${files.map((file) => `  ${file.path}`).join("\n")}\n`);
    return 0;
  }
  if (sub === "criterion-change") return criterionChangeEntries(rest);
  if (sub === "settle") return settlementEntries(rest);
  if (sub === "annotate") {
    rejectUnknown(rest, ["--about", "--note", "--by"]);
    const about = Number(value(rest, "--about"));
    const note = value(rest, "--note");
    const by = value(rest, "--by");
    if (!Number.isInteger(about) || !note || !by) throw new UsageError("ledger annotate needs --about <seq>, --note and --by");
    if (!readLedger().some((entry) => entry.seq === about)) throw new UsageError(`no ledger entry ${about}`);
    const entry = appendLedger({ kind: "annotation", at: new Date().toISOString(), commit: benchEnv().commit, about, note, by });
    process.stdout.write(`${summarize(entry)}\n`);
    return 0;
  }
  throw new UsageError("ledger takes verify, show, genesis, accept, stick-change, criterion-change, settle or annotate");
}

/** G3's entries for the criterion calls changed since --base: each needs a higher version and a reason. */
function criterionChangeEntries(argv: readonly string[]): number {
  rejectUnknown(argv, ["--base", "--why-file", "--by", "--path", "--commit"]);
  const base = value(argv, "--base");
  const whyFile = value(argv, "--why-file");
  const by = value(argv, "--by");
  if (!base || !whyFile || !by) throw new UsageError("ledger criterion-change needs --base, --why-file and --by");
  const reasons = JSON.parse(readFileSync(whyFile, "utf8")) as Record<string, string>;
  const env = benchEnv();
  const globs = values(argv, "--path");
  const read = (path: string) => (existsSync(join(env.repoRoot, path)) ? readFileSync(join(env.repoRoot, path), "utf8") : undefined);
  const changed = criterionChangesSince(env.repoRoot, base, read, (path) => !globs.length || globs.some((glob) => globMatch(glob, path))).filter((change) => change.fromVersion > 0);
  const flat = changed.filter((change) => change.toVersion <= change.fromVersion);
  if (flat.length) throw new UsageError(`changed with no version bump: ${flat.map((change) => `${change.row} (${change.fromVersion} to ${change.toVersion})`).join(", ")}`);
  const unexplained = changed.filter((change) => !reasons[change.row]?.trim());
  if (unexplained.length) throw new UsageError(`no reason in ${whyFile} for ${unexplained.map((change) => change.row).join(", ")}`);
  const entries = readLedger();
  const commit = value(argv, "--commit") ?? env.commit;
  let added = 0;
  for (const change of changed) {
    if (entries.some((entry) => entry.kind === "criterion-change" && entry.row === change.row && entry.toVersion === change.toVersion)) continue;
    const entry = appendLedger({ kind: "criterion-change", at: new Date().toISOString(), commit, row: change.row as CriterionId, fromVersion: change.fromVersion, toVersion: change.toVersion, why: reasons[change.row]!, by });
    process.stdout.write(`${summarize(entry)} ${change.fromVersion} -> ${change.toVersion}\n`);
    added += 1;
  }
  process.stdout.write(`${added} criterion-change entries appended (${changed.length - added} already in the ledger)\n`);
  return 0;
}

/** Settlement entries for gold-exemplar rows: {row, exemplar, ruling, why}[] in --file. */
function settlementEntries(argv: readonly string[]): number {
  rejectUnknown(argv, ["--file", "--commit"]);
  const file = value(argv, "--file");
  if (!file) throw new UsageError("ledger settle needs --file");
  const rows = JSON.parse(readFileSync(file, "utf8")) as Array<{ row: CriterionId; exemplar: string; ruling: "criterion-fixed" | "row-dropped" | "exemplar-fails" | "instrument-gap"; why: string }>;
  const commit = value(argv, "--commit") ?? benchEnv().commit;
  for (const row of rows) {
    if (!["criterion-fixed", "row-dropped", "exemplar-fails", "instrument-gap"].includes(row.ruling) || !row.why?.trim() || !row.exemplar) throw new UsageError(`bad settlement for ${row.row}: ruling must be criterion-fixed, row-dropped, exemplar-fails or instrument-gap, with an exemplar and a why`);
  }
  for (const row of rows) appendLedger({ kind: "settlement", at: new Date().toISOString(), commit, row: row.row, exemplar: row.exemplar, ruling: row.ruling, why: row.why });
  process.stdout.write(`${rows.length} settlement entries appended\n`);
  return 0;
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
    case "stick-change":
      return `${head} ${entry.files.length} files by ${entry.by}: ${entry.why}`;
    case "annotation":
      return `${head} on ${entry.about} by ${entry.by}: ${entry.note}`;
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
    case "journey":
      return journeyCommand(rest);
    case "replay":
      return replayCommand(rest);
    case "perf":
      return perfCommand(rest);
    case "calibrate":
      return calibrateCommand(rest);
    case "exemplars":
      return exemplarsCommand(rest);
    case "blind": {
      const [sub, ...args] = rest;
      if (sub === "build") {
        rejectUnknown(args, ["--row", "--exemplar", "--kit", "--out"]);
        const out = value(args, "--out");
        const exemplar = value(args, "--exemplar");
        const kit = value(args, "--kit");
        return blindBuild({ rows: values(args, "--row") as CriterionId[], ...(exemplar ? { exemplar } : {}), ...(kit ? { kit } : {}), ...(out ? { out } : {}) }, benchEnv(), (text) => process.stdout.write(text));
      }
      if (sub === "ingest") {
        rejectUnknown(args, ["--result", "--key", "--write"]);
        const result = value(args, "--result");
        const key = value(args, "--key");
        if (!result || !key) throw new UsageError("blind ingest needs --result and --key");
        return blindIngest({ result, key, write: has(args, "--write") }, benchEnv(), (text) => process.stdout.write(text));
      }
      throw new UsageError("blind takes build or ingest");
    }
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
