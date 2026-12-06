// The PR 10 gate scorers (bench/data/gates/pr10.json, design-pr10.md 7.3). Each scorer is named as its row and
// reads only what the build under test writes: report.json and the fleet view of `lockstep fleet <label=path>...
// --json --out <dir>` on the pinned sources in the bench cache, `lockstep org --depth judged` on the recorded
// store, and the vitest reports of the PR 10 test files; plus the label files under bench/data/labels. bench
// imports nothing from src/org. A row whose data or command does not exist yet throws CannotScore naming it.
// A fleet run here never passes a live docs or spec URL (a docs reference is a recorded snapshot only) and asks
// no registry; a proof row runs only where LOCKSTEP_GATE_PROVE=1 says Docker is there (decision D4).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { defaultCacheDir } from "../core/paths.js";
import { runProcess } from "../core/proc.js";
import { pool } from "../core/runner.js";
import { fleetSourceArgs } from "../core/sources.js";
import { cliToolRunner, type ToolResult } from "../core/tools.js";
import { subjectMapper, type FleetView, type PinnedOrgRow } from "../truth/tools/fleet-json.js";
import {
  abstainedRight,
  docsSnapshotOf,
  ENDPOINT_KINDS,
  evidenceGaps,
  falseHeadlines,
  findingBasis,
  HEADLINE_KINDS,
  isShown,
  judgedFleetArgs,
  judgedKindOfRow,
  judgedLabelId,
  JUDGED_KINDS,
  knownDriftStrict,
  labelsByOrg,
  precisionLines,
  precisionMeasure,
  PRODUCER_KINDS,
  readJudgedReport,
  REPORT_FILE,
  shownClaims,
  STRATA,
  type AbstainOrg,
  type DocsSite,
  type JudgedLabelFile,
  type JudgedReportDoc,
  type JudgedRun,
  type KnownDriftArtifact,
  type OrgLabels,
  type ReportFinding,
  type ShownClaim,
} from "../truth/tools/org-judged.js";
import { CannotScore, readStoreIndex, replayArgs, STORE_INDEX, type MeasureLine, type OrgMeasure } from "../truth/tools/org.js";
import type { RowScorer, ScorerContext } from "./pr9.js";

const count = (value: number, n: number, lines: MeasureLine[] = [], notes: string[] = []): OrgMeasure => ({ value, n, unit: "count", lines, notes });
const proportion = (successes: number, n: number, lines: MeasureLine[] = [], notes: string[] = []): OrgMeasure => ({ value: n ? successes / n : Number.NaN, successes, n, unit: "proportion", lines, notes });
const readJson = <T>(path: string): T | undefined => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : undefined);

// ------------------------------------------------------------------------------------------------
// Inputs: the pinned lock, the judged labels, the recorded docs snapshots.

interface PinnedLock {
  orgs: PinnedOrgRow[];
}
function lockOf(ctx: ScorerContext): PinnedLock {
  const lock = readJson<PinnedLock>(join(ctx.inputs.dataDir, "corpus", "fleets.lock.json"));
  if (!lock?.orgs?.length) throw new CannotScore("bench/data/corpus/fleets.lock.json lists no pinned org");
  return lock;
}
const pinnedOf = (lock: PinnedLock, org: string): PinnedOrgRow | undefined => lock.orgs.find((row) => row.org === org);

const judgedDir = (ctx: ScorerContext): string => join(ctx.inputs.labelsDir, "wire", "fleet", "judged");

/** Every claim-keyed judged label per org (the kind files under wire/fleet/judged/). */
function judgedLabels(ctx: ScorerContext): Map<string, OrgLabels> {
  // The kind files and five-orgs.json (G10-04's endpoint candidates on five named orgs): both hold claim-keyed
  // cases about the pinned world, so a shown finding on those orgs is read against either.
  const files = [...JUDGED_KINDS.map((kind) => readJson<JudgedLabelFile>(join(ctx.inputs.labelsDir, `${judgedLabelId(kind)}.json`))), readJson<JudgedLabelFile>(join(judgedDir(ctx), "five-orgs.json"))];
  const labels = labelsByOrg(files, lockOf(ctx));
  if (!labels.size) throw new CannotScore("no claim-keyed judged label under bench/data/labels/wire/fleet/judged/ (bench/truth/import/fleet-judged.mjs writes the carried ones)");
  return labels;
}

/** The recorded docs snapshot of an org (design D8: BENCH_CORPUS_DIR, default <repo>/../lockstep-corpus/docs). */
function snapshotOf(ctx: ScorerContext, org: string): { path?: string; why: string } {
  const sites = readJson<{ sites?: DocsSite[] }>(join(ctx.inputs.dataDir, "corpus", "docs-sites.lock.json"));
  return docsSnapshotOf(sites, org, process.env.BENCH_CORPUS_DIR ?? resolve(ctx.inputs.repoRoot, "..", "lockstep-corpus", "docs"));
}

// ------------------------------------------------------------------------------------------------
// One fleet run per org (memoized per check): the view on stdout and report.json in --out.

interface FleetRun extends JudgedRun {
  exit: number | null;
  ms: number;
}
type Variant = "first" | "again" | "prove";

function fleetRun(ctx: ScorerContext, lock: PinnedLock, org: string, variant: Variant = "first"): Promise<FleetRun> {
  return ctx.memo(`fleet10:${variant}:${org}`, async (): Promise<FleetRun> => {
    const pinned = pinnedOf(lock, org);
    const base = { org, stratum: pinned?.stratum ?? "buyer", heldOut: Boolean(pinned?.heldOut), exit: null, ms: 0 } as const;
    if (!pinned) return { ...base, problem: "not pinned in fleets.lock.json" };
    if (!existsSync(ctx.inputs.lockstepCli)) throw new CannotScore(`no build at ${ctx.inputs.lockstepCli} (pnpm build)`);
    const { args, missing } = await fleetSourceArgs(defaultCacheDir(ctx.inputs.repoRoot), pinned.sources);
    if (missing.length) return { ...base, problem: `could not fetch ${missing.length} pinned source(s) into the bench cache: ${missing.slice(0, 2).join("; ")}` };
    const scratch = mkdtempSync(join(tmpdir(), "lockstep-gate10-"));
    try {
      const out = join(scratch, "out");
      mkdirSync(join(scratch, "tmp"), { recursive: true });
      const fleetArgs = [...judgedFleetArgs(args, out, snapshotOf(ctx, org).path), ...(variant === "prove" ? ["--prove"] : [])];
      const result = await cliToolRunner(ctx.inputs.lockstepCli, { cwd: scratch }).run("fleet", fleetArgs, { env: { XDG_CACHE_HOME: join(scratch, "cache"), TMPDIR: join(scratch, "tmp") }, timeoutMs: 900_000 });
      const view = viewOf(result);
      const said = `exit ${result.exit}${result.timedOut ? " (timed out)" : ""}: ${result.stderr.trim().split("\n").at(-1) ?? ""}`.trim();
      const run = { ...base, exit: result.exit, ms: result.ms, ...(view ? { view } : {}) };
      try {
        const report = readJudgedReport(join(out, REPORT_FILE));
        return report ? { ...run, report } : { ...run, problem: `no ${REPORT_FILE} in --out (${said})` };
      } catch (error) {
        return { ...run, problem: error instanceof Error ? error.message : String(error) };
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}

function viewOf(result: ToolResult): FleetView | undefined {
  try {
    const json = result.json() as FleetView | null;
    return json && typeof json === "object" ? json : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The runs of orgs whose report.json the row reads. The first org runs alone: when it writes a view but no
 * report.json the build does not write the judged report (main before PR 10), and the row cannot run.
 */
async function reportRuns(ctx: ScorerContext, orgs: readonly string[], variant: Variant = "first"): Promise<FleetRun[]> {
  const lock = lockOf(ctx);
  const pinned = orgs.filter((org) => pinnedOf(lock, org));
  if (!pinned.length) throw new CannotScore(`none of ${orgs.length} org(s) is pinned in fleets.lock.json`);
  const first = await fleetRun(ctx, lock, pinned[0]!, variant);
  if (!first.report && first.view) throw new CannotScore(`report.json is absent: lockstep fleet --out wrote no ${REPORT_FILE} for ${first.org} (${first.problem}); the build under test does not write the judged report`);
  const runs: FleetRun[] = [first];
  await pool(pinned.slice(1), 4, async (org) => {
    runs.push(await fleetRun(ctx, lock, org, variant));
  });
  runs.sort((a, b) => orgs.indexOf(a.org) - orgs.indexOf(b.org));
  if (!runs.some((run) => run.report)) throw new CannotScore(`no org gave a report.json (${first.org}: ${first.problem ?? "?"})`);
  return runs;
}

const mapOf = (ctx: ScorerContext, run: JudgedRun) => subjectMapper(run.view, pinnedOf(lockOf(ctx), run.org));

interface Labeled {
  runs: FleetRun[];
  labels: Map<string, OrgLabels>;
  claims: ShownClaim[];
}
/** Shown finding-basis claims of the labeled orgs, each with its label. */
function labeledClaims(ctx: ScorerContext): Promise<Labeled> {
  return ctx.memo("labeled-claims", async () => {
    const labels = judgedLabels(ctx);
    const runs = await reportRuns(ctx, [...labels.keys()]);
    const claims = runs.flatMap((run) => shownClaims(run, labels.get(run.org), mapOf(ctx, run), findingBasis));
    return { runs, labels, claims };
  });
}

/**
 * A row whose bar is "none of the shown findings is X" (G10-04, G10-05, G10-06-contradicted) is met by a build that
 * shows nothing. With no finding-basis row shown on any scored org it cannot score: 0 of none is not a measure.
 */
function refuseVacuous(row: string, reports: ReadonlyArray<JudgedReportDoc | undefined>): void {
  if (reports.some((report) => (report?.findings ?? []).some((finding) => isShown(finding) && findingBasis(judgedKindOfRow(finding) ?? "")))) return;
  throw new CannotScore(`${row}: no scored org's report.json shows a finding-basis finding, so "none of the shown findings" holds for no finding at all; the row scores once the show rule lets findings through`);
}

const unread = (runs: readonly FleetRun[]): string[] => {
  const missing = runs.filter((run) => !run.report);
  return missing.length ? [`${missing.length} org(s) gave no report: ${missing.slice(0, 4).map((run) => `${run.org} (${run.problem})`).join("; ")}`] : [];
};

function precisionOf(claims: readonly ShownClaim[], notes: string[]): OrgMeasure {
  const strata = precisionLines(claims, (claim) => claim.stratum, STRATA);
  const heldOut = precisionLines(claims.filter((claim) => claim.heldOut), () => "held-out", ["held-out"])[0]!;
  const measure = precisionMeasure(strata, heldOut, notes);
  if ("cannot" in measure) throw new CannotScore(measure.cannot);
  return measure;
}

// ------------------------------------------------------------------------------------------------
// G10-01, G10-02: precision on class defect of labeled shown findings, per stratum.

export const judgedPrecisionHigh: RowScorer = async (ctx) => {
  const { runs, claims } = await labeledClaims(ctx);
  const high = claims.filter((claim) => claim.shownSeverity === "high");
  return precisionOf(high, [`${high.length} of ${claims.length} shown finding-basis findings are shown at high`, ...unread(runs)]);
};

export const judgedPrecision: RowScorer = async (ctx) => {
  const { runs, claims } = await labeledClaims(ctx);
  return precisionOf(claims, unread(runs));
};

// ------------------------------------------------------------------------------------------------
// G10-03: headline kinds with a passing ledger cell (report.json ledger.reliable, the exported table).

function reliableCells(runs: readonly FleetRun[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const run of runs) {
    for (const cell of run.report?.ledger?.reliable ?? []) {
      const kind = (PRODUCER_KINDS as Record<string, string>)[cell.kind] ?? cell.kind;
      out.set(kind, (out.get(kind) ?? new Set()).add(cell.at));
    }
  }
  return out;
}
async function headlineCells(ctx: ScorerContext): Promise<Map<string, Set<string>>> {
  const { runs } = await labeledClaims(ctx);
  if (!runs.some((run) => run.report?.ledger)) throw new CannotScore("report.json carries no ledger (reliable cells) on any labeled org");
  return reliableCells(runs);
}
const headlineLines = (cells: Map<string, Set<string>>): MeasureLine[] => HEADLINE_KINDS.map((kind) => ({ key: kind, n: cells.has(kind) ? 1 : 0, detail: cells.has(kind) ? `reliable at ${[...cells.get(kind)!].join(", ")}` : "no passing cell" }));

export const headlineKindsShown: RowScorer = async (ctx) => {
  const cells = await headlineCells(ctx);
  return count(HEADLINE_KINDS.filter((kind) => cells.has(kind)).length, HEADLINE_KINDS.length, headlineLines(cells));
};
export const headlineKindsHigh: RowScorer = async (ctx) => {
  const cells = await headlineCells(ctx);
  return count(HEADLINE_KINDS.filter((kind) => cells.get(kind)?.has("high")).length, HEADLINE_KINDS.length, headlineLines(cells));
};

// ------------------------------------------------------------------------------------------------
// G10-04: shown high endpoint findings labeled true-not-defect on the five orgs of five-orgs.json.

export const byDesignShown: RowScorer = async (ctx) => {
  const path = join(judgedDir(ctx), "five-orgs.json");
  const file = readJson<JudgedLabelFile>(path);
  if (!file) throw new CannotScore("bench/data/labels/wire/fleet/judged/five-orgs.json does not exist: every endpoint candidate on the five named orgs, with the ruling and the vendor source that settles it, is labeled in wave 1 (design 7.4)");
  const labels = labelsByOrg([file], lockOf(ctx));
  const runs = await reportRuns(ctx, [...labels.keys()]);
  refuseVacuous("G10-04", runs.map((run) => run.report));
  const lines: MeasureLine[] = [];
  let total = 0;
  for (const run of runs) {
    const claims = shownClaims(run, labels.get(run.org), mapOf(ctx, run), (kind) => ENDPOINT_KINDS.has(kind)).filter((claim) => claim.shownSeverity === "high");
    const byDesign = claims.filter((claim) => claim.ruling === "true-not-defect");
    total += byDesign.length;
    lines.push({ key: run.org, n: claims.length, value: byDesign.length, detail: run.report ? `${byDesign.length} of ${claims.length} shown high endpoint findings labeled true-not-defect` : `no report: ${run.problem}` });
  }
  return count(total, runs.length, lines, unread(runs));
};

// ------------------------------------------------------------------------------------------------
// G10-05: labeled orgs that show findings and no labeled defect, per stratum.

export const falseHeadlinesRow: RowScorer = async (ctx) => {
  const { runs, claims } = await labeledClaims(ctx);
  refuseVacuous("G10-05", runs.map((run) => run.report));
  const byOrg = new Map<string, ShownClaim[]>();
  for (const claim of claims) byOrg.set(claim.org, [...(byOrg.get(claim.org) ?? []), claim]);
  const { lines, orgs } = falseHeadlines(runs, byOrg);
  return count(orgs.length, runs.filter((run) => run.report).length, lines, unread(runs));
};

// ------------------------------------------------------------------------------------------------
// G10-06: known drift, strict, over the items that have an operation.

interface KnownDriftFile {
  items: Array<{ id: string; org: string; operation?: string }>;
}
function knownDrift(ctx: ScorerContext): Promise<ReturnType<typeof knownDriftStrict> & { notes: string[]; reports: Array<JudgedReportDoc | undefined> }> {
  return ctx.memo("known-drift-strict", async () => {
    const artifacts = readJson<{ items?: KnownDriftArtifact[] }>(join(judgedDir(ctx), "known-drift-artifacts.json"));
    if (!artifacts?.items?.length) throw new CannotScore("bench/data/labels/wire/fleet/judged/known-drift-artifacts.json does not exist: the artifact each of the 53 matchable known-drift items must name is labeled in wave 1 (design 7.4)");
    const known = readJson<KnownDriftFile>(join(ctx.inputs.labelsDir, "wire", "fleet", "known-drift.json"));
    if (!known?.items?.length) throw new CannotScore("bench/data/labels/wire/fleet/known-drift.json lists no item");
    const items = known.items.filter((item) => item.operation);
    const runs = await reportRuns(ctx, [...new Set(items.map((item) => item.org))]);
    const reports = new Map<string, JudgedReportDoc | undefined>(runs.map((run) => [run.org, run.report]));
    const byOrg = new Map(runs.map((run) => [run.org, run]));
    const score = knownDriftStrict(items, new Map(artifacts.items.map((item) => [item.id, item])), reports, (org) => (byOrg.get(org) ? mapOf(ctx, byOrg.get(org)!) : (subject: string) => subject));
    return { ...score, notes: unread(runs), reports: runs.map((run) => run.report) };
  });
}
export const knownDriftShown: RowScorer = async (ctx) => {
  const score = await knownDrift(ctx);
  return proportion(score.shownRight.length, score.items, [], [`shown with the right artifact: ${score.shownRight.length}; typed: ${score.typed.length}; untyped: ${score.untyped.length}; contradicted: ${score.contradicted.length}`, ...score.notes]);
};
export const knownDriftUntyped: RowScorer = async (ctx) => {
  const score = await knownDrift(ctx);
  return count(score.untyped.length, score.items - score.shownRight.length, score.untyped.slice(0, 10).map((id) => ({ key: id, n: 1, detail: "not shown right and no typed not-judged or omission reason" })), score.notes);
};
export const knownDriftContradicted: RowScorer = async (ctx) => {
  const score = await knownDrift(ctx);
  refuseVacuous("G10-06-contradicted", score.reports);
  return count(score.contradicted.length, score.items, score.contradicted.map((id) => ({ key: id, n: 1, detail: "a shown row names another artifact as behind" })), score.notes);
};

// ------------------------------------------------------------------------------------------------
// G10-07: abstention on the orgs of abstain-orgs.json.

export const abstention: RowScorer = async (ctx) => {
  const file = readJson<{ orgs?: AbstainOrg[] }>(join(judgedDir(ctx), "abstain-orgs.json"));
  if (!file?.orgs?.length) throw new CannotScore("bench/data/labels/wire/fleet/judged/abstain-orgs.json does not exist: the orgs with no SDK or no readable source and the expected NotJudgedCode are labeled in wave 1 (design 7.4)");
  const lock = lockOf(ctx);
  const lines: MeasureLine[] = [];
  let right = 0;
  for (const expected of file.orgs) {
    const run = await fleetRun(ctx, lock, expected.org);
    const verdict = abstainedRight(run.report, expected);
    if (verdict.ok) right += 1;
    lines.push({ key: expected.org, n: 1, successes: verdict.ok ? 1 : 0, detail: run.report ? verdict.why : `no report: ${run.problem}` });
  }
  return proportion(right, file.orgs.length, lines);
};

// ------------------------------------------------------------------------------------------------
// G10-08: Jotform with no spec, on the recorded docs snapshot only.

const JOTFORM = "jotform";
function jotformSnapshot(ctx: ScorerContext): string {
  const snapshot = snapshotOf(ctx, JOTFORM);
  if (!snapshot.path) throw new CannotScore(`${snapshot.why}; G10-08 runs fleet on the recorded docs snapshot with no --spec, never on the live docs`);
  return snapshot.path;
}
export const jotformStory: RowScorer = async (ctx) => {
  jotformSnapshot(ctx);
  const [run] = await reportRuns(ctx, [JOTFORM]);
  const template = run?.report?.story?.template;
  if (template === undefined) throw new CannotScore("report.json of jotform carries no story template");
  return count(String(template) === "2" ? 1 : 0, 1, [{ key: JOTFORM, n: 1, detail: `story template ${template}: ${(run!.report!.story?.paragraph ?? "").slice(0, 160)}` }]);
};
export const jotformMatrix: RowScorer = async (ctx) => {
  jotformSnapshot(ctx);
  throw new CannotScore("the Jotform docs snapshot is on disk but no scorer compares the report's matrix with wire/fleet/jotform-matrix.json yet; add one in bench/gates/pr10.ts");
};
export const jotformSamplesRead: RowScorer = async (ctx) => {
  jotformSnapshot(ctx);
  throw new CannotScore("the Jotform docs snapshot is on disk but no scorer reads the broken-sample count from the report yet (the number is PR 9's FR-09, only read here); add one in bench/gates/pr10.ts");
};

// ------------------------------------------------------------------------------------------------
// G10-09, G10-10, G10-17: proofs. They run once, on the quiet machine, with Docker and --network none (decision
// D4, design 7.5); elsewhere the rows say so. Nothing here installs or runs a published package on the host.

const PROVE_ENV = "LOCKSTEP_GATE_PROVE";
const PROOF_STATES = new Set(["failed-as-expected", "passed-unexpectedly", "errored"]);
const LANGUAGE: Record<string, string> = { ts: "typescript", typescript: "typescript", js: "typescript", javascript: "typescript", node: "typescript", nodejs: "typescript", py: "python", python: "python", go: "go", golang: "go" };
const languageOf = (row: ReportFinding): string => {
  const raw = (row.fix?.language ?? row.surface?.replace(/^(sdk|local)[:/]/, "") ?? "").toLowerCase();
  return LANGUAGE[raw] ?? LANGUAGE[raw.split("-").at(-1) ?? ""] ?? raw;
};

async function provedRows(ctx: ScorerContext): Promise<{ rows: Array<{ org: string; row: ReportFinding }>; notes: string[] }> {
  if (process.env[PROVE_ENV] !== "1") throw new CannotScore(`not measured: proofs run once on the quiet machine with Docker (--network none, decision D4; design 7.5) and ${PROVE_ENV}=1; this run passes no --prove and runs no published package`);
  return ctx.memo("proved-rows", async () => {
    const labels = judgedLabels(ctx);
    const runs = await reportRuns(ctx, [...labels.keys()], "prove");
    const rows = runs.flatMap((run) => (run.report?.findings ?? []).filter((row) => isShown(row) && ENDPOINT_KINDS.has(judgedKindOfRow(row) ?? "")).map((row) => ({ org: run.org, row })));
    return { rows, notes: unread(runs) };
  });
}

export const failingTestProved: RowScorer = async (ctx) => {
  const { rows, notes } = await provedRows(ctx);
  const mine = rows.filter(({ row }) => ["typescript", "python", "go"].includes(languageOf(row)));
  if (!mine.some(({ row }) => PROOF_STATES.has(row.fix?.proof?.state ?? ""))) throw new CannotScore(`no proof outcome on the ${mine.length} shown endpoint findings on TypeScript, Python and Go surfaces (fix.proof.state is not-run or absent)`);
  const ok = mine.filter(({ row }) => row.fix?.kind === "failingTest" && row.fix.proof?.state === "failed-as-expected");
  return proportion(ok.length, mine.length, [], notes);
};

export const wireReproChecked: RowScorer = async (ctx) => {
  const { rows, notes } = await provedRows(ctx);
  const mine = rows.filter(({ row }) => !["typescript", "python", "go"].includes(languageOf(row)));
  if (!mine.some(({ row }) => typeof row.fix?.checkExit === "number")) throw new CannotScore(`no wire repro check ran on the ${mine.length} shown endpoint findings on other languages (fix.checkExit absent)`);
  const ok = mine.filter(({ row }) => row.fix?.kind === "wireRepro" && row.fix.checkExit === 1);
  return proportion(ok.length, mine.length, [], notes);
};

export const passedUnexpectedly: RowScorer = async (ctx) => {
  const { rows, notes } = await provedRows(ctx);
  const proofs = rows.filter(({ row }) => PROOF_STATES.has(row.fix?.proof?.state ?? ""));
  if (!proofs.length) throw new CannotScore("no proof ran on a shown endpoint finding of the labeled orgs");
  const unexpected = proofs.filter(({ row }) => row.fix?.proof?.state === "passed-unexpectedly");
  const lines = unexpected.map(({ org, row }) => ({ key: `${org} ${row.finding.operationKey ?? row.finding.kind}`, n: 1, detail: `passed unexpectedly: add to the labels as false (${row.finding.subject})` }));
  return proportion(unexpected.length, proofs.length, lines, notes);
};

// ------------------------------------------------------------------------------------------------
// G10-11: the Fix column on the 10 cells of fix-cells.json (decision D7).

const ABSENT = /unknown (command|flag|option|argument)|not a lockstep command|no such command/i;
export const fixCells: RowScorer = async (ctx) => {
  const file = readJson<{ cells?: Array<{ id: string; todayFix?: string }> }>(join(ctx.inputs.labelsDir, "wire", "drift-matrix", "fix-cells.json"));
  if (!file?.cells?.length) throw new CannotScore("bench/data/labels/wire/drift-matrix/fix-cells.json does not exist");
  if (!existsSync(ctx.inputs.lockstepCli)) throw new CannotScore(`no build at ${ctx.inputs.lockstepCli} (pnpm build)`);
  const today = file.cells.reduce<Record<string, number>>((out, cell) => ({ ...out, [cell.todayFix ?? "?"]: (out[cell.todayFix ?? "?"] ?? 0) + 1 }), {});
  const probe = await ctx.memo("fix-help", () => cliToolRunner(ctx.inputs.lockstepCli, { cwd: tmpdir() }).run("fix", ["--help"], { timeoutMs: 60_000 }));
  if (probe.exit === 2 && ABSENT.test(`${probe.stderr}\n${probe.stdout}`)) throw new CannotScore(`the build under test has no fix command (lockstep fix, stage F); ${file.cells.length} cells in fix-cells.json, today ${Object.entries(today).map(([value, n]) => `${n} ${value}`).join(", ")} (regrade)`);
  throw new CannotScore("the fix-cell driver is not written in bench yet (decision D7: a pull request against FakeGitHub or a --write run, then the cell's detect command; or the added test red on the plant and green after the revert); add it in bench/gates/pr10.ts");
};

// ------------------------------------------------------------------------------------------------
// G10-12: cost of `lockstep org --depth judged` on every recorded org.

interface CostRun {
  org: string;
  ms: number;
  rssMb?: number;
  crashed: boolean;
  detail: string;
}
function costRuns(ctx: ScorerContext): Promise<CostRun[]> {
  return ctx.memo("judged-cost", async () => {
    const index = readStoreIndex(ctx.inputs.storeDir);
    if (!index?.entries.length) throw new CannotScore(`no ${STORE_INDEX} listing a snapshot in ${ctx.inputs.storeDir}: G10-12 replays lockstep org --depth judged on every recorded org (the snapshot stage writes the store); today fleet takes 5 to 31 s and 167 to 317 MB on 7 orgs (regrade)`);
    if (!existsSync(ctx.inputs.lockstepCli)) throw new CannotScore(`no build at ${ctx.inputs.lockstepCli} (pnpm build)`);
    const entries = index.entries.filter((entry) => !entry.args.includes("--also"));
    const once = async (entry: (typeof entries)[number]): Promise<CostRun> => {
      const scratch = mkdtempSync(join(tmpdir(), "lockstep-gate10-cost-"));
      try {
        mkdirSync(join(scratch, "tmp"), { recursive: true });
        const result = await cliToolRunner(ctx.inputs.lockstepCli, { cwd: scratch }).run("org", [...replayArgs(ctx.inputs.storeDir, entry), "--depth", "judged"], { env: { XDG_CACHE_HOME: join(scratch, "cache"), TMPDIR: join(scratch, "tmp") }, timeoutMs: 900_000, measureRss: true });
        if (result.exit === 2 && ABSENT.test(result.stderr)) throw new CannotScore(`the build under test has no org --depth judged (${result.stderr.trim().split("\n")[0]})`);
        const crashed = result.timedOut || result.exit === null || ![0, 1, 2].includes(result.exit);
        return { org: entry.org, ms: result.ms, ...(result.rssMb !== undefined ? { rssMb: result.rssMb } : {}), crashed, detail: `exit ${result.exit}${result.timedOut ? " (timed out)" : ""}, ${(result.ms / 1000).toFixed(1)} s${result.rssMb !== undefined ? `, ${Math.round(result.rssMb)} MB` : ""}` };
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    };
    const out: CostRun[] = [await once(entries[0]!)];
    await pool(entries.slice(1), 2, async (entry) => {
      out.push(await once(entry));
    });
    return out;
  });
}
const worst = (runs: readonly CostRun[], by: (run: CostRun) => number): MeasureLine[] => [...runs].sort((a, b) => by(b) - by(a)).slice(0, 5).map((run) => ({ key: run.org, n: 1, value: by(run), detail: run.detail }));

export const judgedCostWall: RowScorer = async (ctx) => {
  const runs = await costRuns(ctx);
  return { value: Math.max(...runs.map((run) => run.ms)), n: runs.length, unit: "ms", lines: worst(runs, (run) => run.ms), notes: [] };
};
export const judgedCostRss: RowScorer = async (ctx) => {
  const runs = await costRuns(ctx);
  const measured = runs.filter((run) => run.rssMb !== undefined);
  if (!measured.length) throw new CannotScore("peak RSS was not measured (/usr/bin/time is not on this machine)");
  return count(Math.max(...measured.map((run) => run.rssMb!)), runs.length, worst(measured, (run) => run.rssMb!), [`${measured.length} of ${runs.length} runs measured, MB`]);
};
export const judgedCostCrashes: RowScorer = async (ctx) => {
  const runs = await costRuns(ctx);
  const crashed = runs.filter((run) => run.crashed);
  return count(crashed.length, runs.length, crashed.map((run) => ({ key: run.org, n: 1, detail: run.detail })));
};

// ------------------------------------------------------------------------------------------------
// G10-13: two runs per labeled org, same inputs: digest and score.value equal.

export const judgedDeterminism: RowScorer = async (ctx) => {
  const labels = judgedLabels(ctx);
  const orgs = [...labels.keys()];
  const first = await reportRuns(ctx, orgs);
  const again = await reportRuns(ctx, orgs, "again");
  const lines: MeasureLine[] = [];
  let differ = 0;
  let compared = 0;
  for (const run of first) {
    const other = again.find((candidate) => candidate.org === run.org);
    if (!run.report || !other?.report) continue;
    compared += 1;
    const same = run.report.digest === other.report.digest && (run.report.score?.value ?? null) === (other.report.score?.value ?? null);
    if (!same) {
      differ += 1;
      lines.push({ key: run.org, n: 1, detail: `digest ${run.report.digest ?? "none"} then ${other.report.digest ?? "none"}; score ${run.report.score?.value ?? "none"} then ${other.report.score?.value ?? "none"}` });
    }
  }
  if (!first.some((run) => run.report?.digest)) throw new CannotScore("report.json carries no digest on any labeled org");
  return count(differ, compared, lines, unread(first));
};

// ------------------------------------------------------------------------------------------------
// G10-14: FR-10's evidence check on every shown row of the labeled orgs' fleet views. It reads the view, so it
// measures a build that writes no report.json too.

export const judgedEvidence: RowScorer = async (ctx) => {
  const lock = lockOf(ctx);
  const orgs = [...judgedLabels(ctx).keys()].filter((org) => pinnedOf(lock, org));
  const runs: FleetRun[] = [];
  await pool(orgs, 4, async (org) => {
    runs.push(await fleetRun(ctx, lock, org));
  });
  runs.sort((a, b) => orgs.indexOf(a.org) - orgs.indexOf(b.org));
  const lines: MeasureLine[] = [];
  let shown = 0;
  let complete = 0;
  for (const run of runs) {
    if (!run.view) {
      lines.push({ key: run.org, n: 0, detail: `no view: ${run.problem ?? `exit ${run.exit}`}` });
      continue;
    }
    const docs = snapshotOf(ctx, run.org).path;
    const rootOf = (side: string): string | undefined => {
      if (side === "docs") return docs;
      const surface = (run.view!.surfaces ?? []).find((row) => row.id === side || (row.label !== undefined && (`sdk:${row.label}` === side || row.label === side)));
      return surface?.source && existsSync(surface.source) ? surface.source : undefined;
    };
    const result = evidenceGaps(run.view, rootOf);
    const gapped = new Set(result.gaps.map((gap) => gap.row));
    shown += result.shown;
    complete += result.shown - gapped.size;
    lines.push({ key: run.org, n: result.shown, successes: result.shown - gapped.size, detail: result.gaps.length ? `first gap: ${result.gaps[0]!.row} ${result.gaps[0]!.why}` : "every shown row complete" });
  }
  if (!runs.some((run) => run.view)) throw new CannotScore(`fleet gave no view on any labeled org (${runs[0]?.org}: ${runs[0]?.problem ?? "?"})`);
  if (!shown) throw new CannotScore("no shown row on the labeled orgs' views");
  return proportion(complete, shown, lines);
};

// ------------------------------------------------------------------------------------------------
// G10-15, G10-16, G10-18: the stage acceptance tests, run through vitest in the repository under test. Absent
// files mean the stage is not built.

async function vitestRow(ctx: ScorerContext, match: (file: string) => boolean, what: string): Promise<OrgMeasure> {
  const testDir = join(ctx.inputs.repoRoot, "test");
  const files = existsSync(testDir) ? readdirSync(testDir).filter(match).sort() : [];
  if (!files.length) throw new CannotScore(`no ${what} test in test/ of the repository under test: the stage is not built`);
  return ctx.memo(`vitest:${files.join(",")}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-gate10-vitest-"));
    try {
      const out = join(dir, "vitest.json");
      const result = await runProcess("pnpm", ["exec", "vitest", "run", ...files.map((file) => `test/${file}`), "--reporter=json", `--outputFile=${out}`], { cwd: ctx.inputs.repoRoot, timeoutMs: 900_000 });
      const report = readJson<{ numTotalTests?: number; numFailedTests?: number; testResults?: Array<{ name: string; status: string }> }>(out);
      if (!report?.numTotalTests) throw new CannotScore(`vitest ran no test in ${files.join(", ")} (exit ${result.exit}): ${result.stderr.trim().split("\n").slice(-2).join(" ")}`);
      const failed = (report.testResults ?? []).filter((file) => file.status !== "passed").map((file) => ({ key: file.name.slice(ctx.inputs.repoRoot.length + 1), n: 1, detail: file.status }));
      return count(report.numFailedTests ?? 0, report.numTotalTests, failed, [`${files.join(", ")}: ${report.numTotalTests - (report.numFailedTests ?? 0)} of ${report.numTotalTests} tests pass (vitest, not lockstep fix --rescore)`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
export const dashboardAcceptance: RowScorer = (ctx) => vitestRow(ctx, (file) => file === "org-dashboard.test.ts", "dashboard (stage D, test/org-dashboard.test.ts)");
export const scoreHonesty: RowScorer = (ctx) => vitestRow(ctx, (file) => file === "org-score.test.ts", "score property (stage S, test/org-score.test.ts)");
export const fixTestsGreen: RowScorer = (ctx) => vitestRow(ctx, (file) => /^org-fix-.*\.test\.ts$/.test(file), "planted fix cell (stage F, test/org-fix-*.test.ts)");

// ------------------------------------------------------------------------------------------------
// G10-19: shown findings with no label, over shown, on the labeled orgs.

export const unjudgedShare: RowScorer = async (ctx) => {
  const { runs, claims } = await labeledClaims(ctx);
  if (!claims.length) throw new CannotScore("nothing is shown on the labeled orgs");
  const lines = STRATA.map((stratum) => {
    const mine = claims.filter((claim) => claim.stratum === stratum);
    return { key: stratum, n: mine.length, successes: mine.filter((claim) => !claim.ruling).length, stratum: true as const };
  });
  return proportion(claims.filter((claim) => !claim.ruling).length, claims.length, lines, unread(runs));
};

export const PR10_SCORERS: Record<string, RowScorer> = {
  "judged-precision-high": judgedPrecisionHigh,
  "judged-precision": judgedPrecision,
  "headline-kinds-shown": headlineKindsShown,
  "headline-kinds-high": headlineKindsHigh,
  "by-design-shown": byDesignShown,
  "false-headlines": falseHeadlinesRow,
  "known-drift-strict-shown": knownDriftShown,
  "known-drift-strict-untyped": knownDriftUntyped,
  "known-drift-strict-contradicted": knownDriftContradicted,
  abstention,
  "jotform-no-spec-matrix": jotformMatrix,
  "jotform-story": jotformStory,
  "jotform-samples-read": jotformSamplesRead,
  "failing-test-proved": failingTestProved,
  "wire-repro-checked": wireReproChecked,
  "fix-cells": fixCells,
  "judged-cost-wall": judgedCostWall,
  "judged-cost-rss": judgedCostRss,
  "judged-cost-crashes": judgedCostCrashes,
  "judged-determinism": judgedDeterminism,
  "judged-evidence": judgedEvidence,
  "dashboard-acceptance": dashboardAcceptance,
  "score-honesty": scoreHonesty,
  "passed-unexpectedly": passedUnexpectedly,
  "fix-tests-green": fixTestsGreen,
  "unjudged-share": unjudgedShare,
};
