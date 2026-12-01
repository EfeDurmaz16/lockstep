// The PR 9 gate scorers (bench/data/gates/pr9.json, design-pr9.md 7.2). Each scorer is named as its row and
// reads the truth tool of the row's data set (bench/truth/tools/surface.ts, blame.ts, docs.ts) against the
// build under test (GateInputs.lockstepCli). A row whose data does not exist, whose snapshot is pending
// (decision D8) or whose command is not built throws CannotScore with that reason: no number is invented.
// Requested by the founder on 2026-12-01 (PR 9 repair: G9 rows printed CANNOT RUN for want of a scorer).
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Tier } from "../core/criterion.js";
import { MutationNotApplied } from "../core/mutation.js";
import { benchEnv, defaultCacheDir } from "../core/paths.js";
import { pool, runBench } from "../core/runner.js";
import { pinnedSource } from "../core/sources.js";
import { cliToolRunner } from "../core/tools.js";
import type { CriterionId, Verdict } from "../core/types.js";
import { readBlameCases, scoreBlame, type ArtifactId, type BlameRunner, type BlameScore, type CaseClaim, type LineageFacts } from "../truth/tools/blame.js";
import { mutationOf, pendingSites, plantsRoot, readDocsPlants, readDocsSites, readJotformSamples, scoreJotform, scorePlants, type DocsControl, type DocsPlant } from "../truth/tools/docs.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../truth/tools/org.js";
import { readHandbuilt, readHosted, readKnown, scoreAudited, scoreHosted, scoreKnown, surfaceKey, type KnownItem, type SurfaceReportShape } from "../truth/tools/surface.js";
import type { GateInputs, GateRow } from "./check.js";

/** What a PR 9 scorer gets from the gate check: its inputs and a memo shared by the rows of one check. */
export interface ScorerContext {
  readonly inputs: GateInputs;
  memo<T>(key: string, make: () => Promise<T>): Promise<T>;
}
export type RowScorer = (ctx: ScorerContext, row: GateRow) => Promise<OrgMeasure>;

const count = (value: number, n: number, lines: MeasureLine[] = [], notes: string[] = []): OrgMeasure => ({ value, n, unit: "count", lines, notes });

// ------------------------------------------------------------------------------------------------
// Hand-built surfaces (G9-01, G9-03, G9-15): audit-surface on pinned clones, fetched once into the bench cache.

interface Pin {
  repo: string;
  sha: string;
  dir?: string;
}

/** The local tree of each pin; CannotScore names every pin that could not be fetched. */
async function clones(ctx: ScorerContext, pins: readonly Pin[]): Promise<Map<string, string>> {
  const cache = defaultCacheDir(ctx.inputs.repoRoot);
  const out = new Map<string, string>();
  const failed: string[] = [];
  await pool([...new Map(pins.map((pin) => [`${pin.repo}@${pin.sha}`, pin])).values()], 4, async (pin) => {
    try {
      out.set(`${pin.repo}@${pin.sha}`, await ctx.memo(`clone:${pin.repo}@${pin.sha}`, () => pinnedSource(cache, pin.repo, pin.sha)));
    } catch (error) {
      failed.push(`${pin.repo}@${pin.sha.slice(0, 12)} (${error instanceof Error ? error.message.split("\n")[0] : String(error)})`);
    }
  });
  if (failed.length) throw new CannotScore(`${failed.length} pinned source(s) could not be fetched into ${join(cache, "sources")}: ${failed.slice(0, 3).join("; ")}${failed.length > 3 ? "; ..." : ""}`);
  return out;
}

/** One audit-surface run, --json; undefined when stdout is not a report. Memoized on its arguments. */
function auditSurface(ctx: ScorerContext, args: readonly string[]): Promise<{ report?: SurfaceReportShape; exit: number | null; stderr: string }> {
  return ctx.memo(`audit-surface:${JSON.stringify(args)}`, async () => {
    if (!existsSync(ctx.inputs.lockstepCli)) throw new CannotScore(`no build at ${ctx.inputs.lockstepCli} (pnpm build)`);
    const scratch = mkdtempSync(join(tmpdir(), "lockstep-gate9-"));
    try {
      const tool = cliToolRunner(ctx.inputs.lockstepCli, { cwd: scratch });
      const result = await tool.run("audit-surface", [...args, "--json"], { env: { XDG_CACHE_HOME: join(scratch, "cache") }, timeoutMs: 600_000 });
      let report: SurfaceReportShape | undefined;
      try {
        const json = result.json() as Partial<SurfaceReportShape>;
        if (typeof json?.audited === "boolean") report = { audited: json.audited, findings: json.findings ?? [], facts: json.facts ?? [], ...(json.notAudited ? { notAudited: json.notAudited } : {}) };
      } catch {
        report = undefined;
      }
      if (/unknown command|Unknown command/.test(result.stderr) && !report) throw new CannotScore(`the build under test has no audit-surface command (${result.stderr.trim().split("\n")[0]})`);
      return { ...(report ? { report } : {}), exit: result.exit, stderr: result.stderr };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}

const treeOf = (local: Map<string, string>, pin: Pin): string => join(local.get(`${pin.repo}@${pin.sha}`)!, pin.dir ?? "");
const failLine = (run: { report?: SurfaceReportShape; exit: number | null; stderr: string }): string =>
  run.report ? `${run.report.notAudited?.code ?? "not audited"}: ${run.report.notAudited?.detail ?? ""}`.trim() : `no report (exit ${run.exit}): ${run.stderr.trim().split("\n").at(-1) ?? ""}`;

export const surfacesAudited: RowScorer = async (ctx) => {
  const lock = readHandbuilt(ctx.inputs.dataDir);
  if (!lock?.sources?.length) throw new CannotScore("bench/data/corpus/handbuilt.lock.json lists no sources");
  const local = await clones(ctx, lock.sources);
  const reports = new Map<string, SurfaceReportShape | undefined>();
  const runs = new Map<string, Awaited<ReturnType<typeof auditSurface>>>();
  await pool(lock.sources, 4, async (source) => {
    const run = await auditSurface(ctx, [`${source.kind}=${treeOf(local, source)}`]);
    runs.set(surfaceKey(source), run);
    reports.set(surfaceKey(source), run.report);
  });
  const score = scoreAudited(lock.sources, reports);
  const lines = score.notAudited.map(({ key }) => ({ key, n: 0, detail: failLine(runs.get(key)!) }));
  const byCode = new Map<string, number>();
  for (const run of runs.values()) if (!run.report?.audited) byCode.set(run.report?.notAudited?.code ?? "no report", (byCode.get(run.report?.notAudited?.code ?? "no report") ?? 0) + 1);
  const why = [...byCode].sort((a, b) => b[1] - a[1]).map(([code, n]) => `${n} ${code}`).join(", ");
  // The lock pins each source but names no reference (spec, docs or sibling SDK), so none is passed.
  return count(score.audited, score.sources, lines, [`${score.audited} of ${score.sources} pinned sources audited (recorded clones; the lock names no reference, so none is given)${why ? `; not audited: ${why}` : ""}`]);
};

/** The audit-surface arguments of one known item's surface: the reference the label names, as a local path. */
function knownArgs(item: KnownItem & { reference?: { kind: string; repo?: string; sha?: string; file?: string } }, surface: Pin & { kind: "cli" | "mcp" }, local: Map<string, string>): string[] {
  const args = [`${surface.kind}=${treeOf(local, surface)}`];
  const reference = item.reference;
  if (reference?.repo && reference.sha) {
    const tree = treeOf(local, { repo: reference.repo, sha: reference.sha });
    if (reference.kind === "spec") args.push("--spec", join(tree, reference.file ?? ""));
    else if (reference.kind === "sdk") args.push("--sdk", tree);
  }
  return args;
}

/** What a report shows for one known item: audited or why not, and the rows of the expected kind. */
function summary(report: SurfaceReportShape | undefined, kind: string): string {
  if (!report) return "no report";
  const rows = [...report.findings, ...report.facts].filter((row) => row.kind === kind);
  return `${report.audited ? "audited" : `not audited (${report.notAudited?.code})`}, ${rows.length} row(s) of kind ${kind}${rows.length ? `: ${rows.slice(0, 3).map((row) => row.claim ?? row.code).join(" | ")}` : ""}`;
}

export const surfaceKnownItems: RowScorer = async (ctx) => {
  const known = readKnown(ctx.inputs.dataDir) as { items: Array<KnownItem & { reference?: { kind: string; repo?: string; sha?: string; file?: string } }> } | undefined;
  if (!known?.items?.length) throw new CannotScore("bench/data/labels/wire/surface/known.json lists no items");
  const surfacesOf = (item: KnownItem) => item.surfaces ?? (item.surface ? [item.surface] : []);
  const pins: Pin[] = known.items.flatMap((item) => [...surfacesOf(item), ...(item.reference?.repo && item.reference.sha ? [{ repo: item.reference.repo, sha: item.reference.sha }] : [])]);
  const local = await clones(ctx, pins);
  const reports = new Map<string, SurfaceReportShape | undefined>();
  const notes: string[] = [];
  for (const item of known.items) {
    for (const surface of surfacesOf(item)) {
      const run = await auditSurface(ctx, knownArgs(item, surface, local));
      reports.set(surfaceKey(surface), run.report);
    }
    // design D7: the dead-host item needs --probe with a recorded answer; the CLI has no recorded-probe input and a
    // bench run sends nothing to a vendor host, so the surfaces are audited without --probe.
    if (item.expect.kind === "dead-default-host") notes.push(`${item.id}: audited without --probe (the CLI takes no recorded probe answer and bench sends nothing to a vendor host); the item is met only if a fact or finding of kind ${item.expect.kind} names ${item.expect.host ?? "the host"} without a probe`);
  }
  const score = scoreKnown(known.items, reports);
  const lines = known.items.map((item) => ({ key: item.id, n: 1, detail: `${score.missed.includes(item.id) ? "missed" : "met"}; ${(item.surfaces ?? (item.surface ? [item.surface] : [])).map((surface) => summary(reports.get(surfaceKey(surface)), item.expect.kind)).join("; ")}` }));
  return count(score.met, score.items, lines, notes);
};

export const hostedMcp: RowScorer = async (ctx) => {
  const hosted = readHosted(ctx.inputs.dataDir);
  if (!hosted?.items?.length) throw new CannotScore("bench/data/labels/wire/surface/hosted.json lists no items");
  // The label rule: the repository clone where one is pinned, else only the URL; never a credential.
  const pinned = hosted.items.filter((item): item is typeof item & { sha: string } => typeof item.sha === "string");
  const local = await clones(ctx, pinned);
  const reports = new Map<string, SurfaceReportShape | undefined>();
  const lines: MeasureLine[] = [];
  for (const item of hosted.items) {
    const target = item.sha ? treeOf(local, { repo: item.repo, sha: item.sha }) : item.url;
    if (!target) {
      lines.push({ key: item.id, n: 1, detail: "missed: no clone and no URL to give audit-surface" });
      continue;
    }
    const run = await auditSurface(ctx, [`${item.kind}=${target}`]);
    reports.set(surfaceKey(item), run.report);
    const report = run.report;
        const met = Boolean(report && !report.audited && report.notAudited?.code === item.expect.reason && report.findings.length === 0);
    lines.push({ key: item.id, n: 1, detail: `${met ? "met" : "missed"}: ${report ? `${report.audited ? "audited" : report.notAudited?.code}, ${report.findings.length} finding(s)` : failLine(run)}` });
  }
  const score = scoreHosted(hosted.items, reports);
  return count(score.met, score.items, lines);
};

export const surfaceFindingPrecision: RowScorer = async (ctx) => {
  const path = join(ctx.inputs.labelsDir, "wire", "surface", "findings.json");
  if (!existsSync(path)) throw new CannotScore("bench/data/labels/wire/surface/findings.json does not exist: the 100 shown findings are sampled and labeled after the first full run (design 7.3)");
  throw new CannotScore(`${path} exists but no scorer reads its format yet; add one in bench/gates/pr9.ts`);
};

// ------------------------------------------------------------------------------------------------
// Blame (G9-04, G9-05): the 40 cases through the build under test's own lineageOf and triangulate.

interface TriangulateModule {
  triangulate(claims: readonly unknown[], options?: { facts?: unknown }): { disagreements: Array<{ verdict: { blamed: readonly ArtifactId[] } }> };
}
interface LineageModule {
  lineageOf(artifact: ArtifactId, facts: LineageFacts): string;
}

/**
 * The triangulator of the build under test, loaded from its dist (dist/src/triangulate next to cli.js), the
 * same build the other rows run as a CLI. bench imports nothing from src/triangulate: there is no command
 * that triangulates claims, so the built module is the only way to measure it.
 */
export async function builtBlameRunner(lockstepCli: string): Promise<BlameRunner> {
  const dir = join(dirname(lockstepCli), "triangulate");
  const blamePath = join(dir, "blame.js");
  const lineagePath = join(dir, "lineage.js");
  if (!existsSync(blamePath) || !existsSync(lineagePath)) throw new CannotScore(`the build under test has no triangulator (${blamePath} and lineage.js); build a PR 9 tree`);
  const blame = (await import(pathToFileURL(blamePath).href)) as Partial<TriangulateModule>;
  const lineage = (await import(pathToFileURL(lineagePath).href)) as Partial<LineageModule>;
  if (typeof blame.triangulate !== "function" || typeof lineage.lineageOf !== "function") throw new CannotScore(`${dir}: triangulate or lineageOf is not exported`);
  const { triangulate } = blame as TriangulateModule;
  const { lineageOf } = lineage as LineageModule;
  return (claims: CaseClaim[], facts: LineageFacts) => {
    const withLineage = claims.map((claim) => ({ ...claim, lineage: lineageOf(claim.artifact, facts) }));
    const { disagreements } = triangulate(withLineage, { facts });
    return disagreements.length ? disagreements[0]!.verdict.blamed : [];
  };
}

function blameScore(ctx: ScorerContext): Promise<BlameScore> {
  return ctx.memo("blame", async () => {
    const file = readBlameCases(ctx.inputs.labelsDir);
    if (!file) throw new CannotScore("bench/data/labels/wire/blame/cases.json does not exist");
    return scoreBlame(file.cases, await builtBlameRunner(ctx.inputs.lockstepCli));
  });
}

const wrongNote = (score: BlameScore): string[] => (score.wrong.length ? [`wrong: ${score.wrong.map((item) => `${item.id} (expected [${item.expected.join(", ")}], got ${item.got ? `[${item.got.join(", ")}]` : "no verdict"})`).join("; ")}`] : []);
const splitLines = (score: BlameScore): MeasureLine[] => (["tune", "heldout"] as const).map((split) => ({ key: split === "heldout" ? "held-out" : split, n: score.bySplit[split].cases, successes: score.bySplit[split].correct }));

export const blameAccuracy: RowScorer = async (ctx) => {
  const score = await blameScore(ctx);
  return count(score.correct, score.cases, splitLines(score), wrongNote(score));
};

export const blameAccuracyHeldout: RowScorer = async (ctx) => {
  const score = await blameScore(ctx);
  const heldout = score.bySplit.heldout;
  return { value: heldout.cases ? heldout.correct / heldout.cases : Number.NaN, successes: heldout.correct, n: heldout.cases, unit: "proportion", lines: [], notes: wrongNote({ ...score, wrong: score.wrong.filter((item) => readBlameCases(ctx.inputs.labelsDir)?.cases.find((entry) => entry.id === item.id)?.split === "heldout") }) };
};

export const blameOnTies: RowScorer = async (ctx) => {
  const score = await blameScore(ctx);
  const file = readBlameCases(ctx.inputs.labelsDir)!;
  const blamed = score.wrong.filter((item) => item.got?.length && file.cases.find((entry) => entry.id === item.id)?.control).map((item) => `${item.id} blamed [${item.got!.join(", ")}]`);
  return count(score.controlsBlamed, score.controls, [], blamed.length ? [`controls with a blamed artifact: ${blamed.join("; ")}`] : []);
};

// ------------------------------------------------------------------------------------------------
// Docs plants (G9-09): docs-check on each planted Harbor page with the Harbor spec and SDKs.

interface DocsReportShape {
  examples: Array<{ code: string; findings?: string[] }>;
  findings: Array<{ fingerprint: string; kind: string; severity: string }>;
}
const SEVERE_OR_LOW = new Set(["critical", "high", "medium", "low"]);

/** The finding kinds docs-check reports for one plant (on the planted block) or control (on the whole page). */
async function plantOutcome(ctx: ScorerContext, plants: NonNullable<ReturnType<typeof readDocsPlants>>, entry: DocsPlant | DocsControl, isPlant: boolean): Promise<{ kinds?: string[]; detail: string }> {
  const root = mkdtempSync(join(tmpdir(), "lockstep-gate9-plant-"));
  try {
    cpSync(plantsRoot(ctx.inputs.dataDir), root, { recursive: true });
    if (entry.mutation) {
      try {
        await mutationOf({ mutation: entry.mutation }).apply(root);
      } catch (error) {
        // A plant that no longer applies is a label to fix (PR 1 rule DM-13), not a miss of the build.
        if (error instanceof MutationNotApplied) throw new CannotScore(`plant ${entry.id} no longer applies to ${entry.page}: ${error.message}`);
        throw error;
      }
    }
    const repo = ctx.inputs.repoRoot;
    const args = [join(root, entry.page), "--spec", join(repo, plants.spec), "--host", (plants as { host?: string }).host ?? "api.harbor.test", "--format", "json"];
    for (const [language, dir] of Object.entries((plants as { sdks?: Record<string, string> }).sdks ?? {})) args.push("--sdk", `${language === "typescript" ? "ts" : language === "python" ? "py" : language}:${join(repo, dir)}`);
    const tier = (entry as { tier?: string }).tier;
    if (tier === "executed") args.push("--execute", "--run");
    const result = await cliToolRunner(ctx.inputs.lockstepCli, { cwd: root }).run("docs-check", args, { env: { XDG_CACHE_HOME: join(root, ".cache") }, timeoutMs: 300_000 });
    let report: DocsReportShape;
    try {
      report = result.json() as DocsReportShape;
    } catch {
      return { detail: `no JSON report (exit ${result.exit}): ${result.stderr.trim().split("\n").at(-1) ?? ""}` };
    }
    const byPrint = new Map(report.findings.map((finding) => [finding.fingerprint, finding]));
    if (!isPlant) {
      const kinds = report.findings.filter((finding) => SEVERE_OR_LOW.has(finding.severity)).map((finding) => finding.kind);
      return { kinds, detail: kinds.length ? `findings: ${kinds.join(", ")}` : "clean" };
    }
    const replace = entry.mutation!.replace.trim();
    const blocks = report.examples.filter((example) => example.code.includes(replace));
    if (!blocks.length) return { kinds: [], detail: "no block holds the planted text" };
    const kinds = blocks.flatMap((block) => (block.findings ?? []).map((print) => byPrint.get(print)?.kind).filter((kind): kind is string => Boolean(kind)));
    return { kinds, detail: kinds.length ? `kinds on the block: ${[...new Set(kinds)].join(", ")}` : "no finding on the planted block" };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function plantRun(ctx: ScorerContext) {
  return ctx.memo("docs-plants", async () => {
    const plants = readDocsPlants(ctx.inputs.dataDir);
    if (!plants) throw new CannotScore("bench/data/plants/docs/plants.json does not exist");
    if (!existsSync(ctx.inputs.lockstepCli)) throw new CannotScore(`no build at ${ctx.inputs.lockstepCli} (pnpm build)`);
    const outcomes = new Map<string, readonly string[] | undefined>();
    const details = new Map<string, string>();
    const work = [...plants.plants.map((entry) => ({ entry, isPlant: true })), ...plants.controls.map((entry) => ({ entry, isPlant: false }))];
    await pool(work, 4, async ({ entry, isPlant }) => {
      const outcome = await plantOutcome(ctx, plants, entry, isPlant);
      outcomes.set(entry.id, outcome.kinds);
      details.set(entry.id, outcome.detail);
    });
    return { plants, score: scorePlants(plants.plants, plants.controls, outcomes), details };
  });
}

export const docsPlantsExecuted: RowScorer = async (ctx) => {
  const { plants, score, details } = await plantRun(ctx);
  const missed = plants.plants.filter((plant) => plant.tier === "executed" && score.missed.includes(plant.id));
  return count(score.executed.caught, score.executed.plants, missed.map((plant) => ({ key: plant.id, n: 0, detail: `expected ${plant.expect.kind}; ${details.get(plant.id)}` })));
};

export const docsPlantsStatic: RowScorer = async (ctx) => {
  const plants = readDocsPlants(ctx.inputs.dataDir);
  if (plants && !plants.plants.some((plant) => plant.tier === "static")) {
    const missing = (plants as { missing?: { languages?: string[] } }).missing;
    throw new CannotScore(`plants/docs/plants.json holds no static-tier plant (${missing?.languages?.join(", ") ?? "Java, PHP, Ruby, C#"} not written: no Harbor pages or SDKs in those languages)`);
  }
  const { score } = await plantRun(ctx);
  return count(score.static.caught, score.static.plants);
};

export const docsPlantsControls: RowScorer = async (ctx) => {
  const { score, details } = await plantRun(ctx);
  return count(score.controls.clean, score.controls.controls, score.noisyControls.map((id) => ({ key: id, n: 0, detail: details.get(id) ?? "no run" })));
};

// ------------------------------------------------------------------------------------------------
// Jotform samples (G9-12): the row's command is fleet-report/FR-09, which runs `docs-check <docs> --format json`
// with no spec input and reads each labeled sample's status by its id. The scorer runs the same command and
// scores it with scoreJotform; when no labeled id is among the examples the run says nothing about the
// samples (0 found and 0 false would be vacuous), so the row cannot run and says why.

export const jotformSamplesFound: RowScorer = async (ctx) => {
  const run = await jotformRun(ctx);
  return count(run.found, run.broken, [], [run.note]);
};
export const jotformSamplesFalse: RowScorer = async (ctx) => {
  const run = await jotformRun(ctx);
  return count(run.falseFound, run.notBroken, [], [run.note]);
};

function jotformRun(ctx: ScorerContext): Promise<{ found: number; broken: number; falseFound: number; notBroken: number; note: string }> {
  return ctx.memo("jotform", async () => {
    const samples = readJotformSamples(ctx.inputs.dataDir);
    if (!samples) throw new CannotScore("bench/data/labels/wire/fleet/jotform-samples.json does not exist");
    if (!existsSync(ctx.inputs.lockstepCli)) throw new CannotScore(`no build at ${ctx.inputs.lockstepCli} (pnpm build)`);
    const snapshot = (samples as { docsSnapshot?: { state?: string } }).docsSnapshot?.state;
    const scratch = mkdtempSync(join(tmpdir(), "lockstep-gate9-jotform-"));
    try {
      const result = await cliToolRunner(ctx.inputs.lockstepCli, { cwd: scratch }).run("docs-check", [samples.docs, "--format", "json"], { env: { XDG_CACHE_HOME: join(scratch, "cache") }, timeoutMs: 600_000 });
      let examples: Array<{ id: string; status: string }> = [];
      let pages = 0;
      try {
        const doc = result.json() as { examples?: Array<{ id: string; status: string }>; counts?: { pages?: number } };
        examples = doc.examples ?? [];
        pages = doc.counts?.pages ?? 0;
      } catch {
        throw new CannotScore(`docs-check ${samples.docs} gave no JSON report (exit ${result.exit}): ${result.stderr.trim().split("\n").at(-1) ?? ""}`);
      }
      const status = new Map(examples.map((example) => [example.id, example.status]));
      const matched = samples.samples.filter((sample) => status.has(sample.id)).length;
      const read = `docs-check ${samples.docs}${snapshot === "pending" ? " (live: the docs snapshot is pending, design D8)" : ""} exit ${result.exit}, ${pages} page(s), ${examples.length} example(s)`;
      if (!matched) {
        throw new CannotScore(`${read}; none of the ${samples.samples.length} labeled sample ids (<template>-<language>) is among the example ids${examples.length ? ` (for example ${examples[0]!.id})` : ""}, so the run says nothing about the samples (the label note: docs-check must emit these ids or a map from them)`);
      }
      const score = scoreJotform(samples.samples, status);
      return { ...score, note: `${read}; ${matched} of ${samples.samples.length} labeled samples among the examples` };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
}

// ------------------------------------------------------------------------------------------------
// Rubric rows PR 9 owns: the row's criterion, run at the tier its command names; 1 for pass.

function rubricVerdicts(ctx: ScorerContext, id: CriterionId, tier: Tier): Promise<Verdict[]> {
  return ctx.memo(`rubric:${id}:${tier}`, async () => {
    if (!existsSync(ctx.inputs.lockstepCli)) throw new CannotScore(`no build at ${ctx.inputs.lockstepCli} (pnpm build)`);
    const env = benchEnv({ repoRoot: ctx.inputs.repoRoot, lockstepCli: ctx.inputs.lockstepCli });
    const result = await runBench({ tier, ids: [id], includeFacts: false, includeJourneys: false, includeTruth: false, includePerf: false }, env, { ...(ctx.inputs.log ? { log: ctx.inputs.log } : {}) });
    return result.verdicts.filter((verdict) => verdict.criterion === id);
  });
}

/** 1 when every verdict of the row passes (not-applicable subjects aside), 0 when one fails or is partial. */
export function rubricMeasure(id: string, verdicts: readonly Verdict[]): OrgMeasure {
  if (!verdicts.length) throw new CannotScore(`${id} gave no verdict`);
  const lines = verdicts.map((verdict) => ({ key: verdict.subject, n: 1, successes: verdict.status === "pass" ? 1 : 0, detail: `${verdict.status}: ${verdict.note}` }));
  if (verdicts.some((verdict) => verdict.status === "fail" || verdict.status === "partial")) return count(0, 1, lines);
  const unknown = verdicts.filter((verdict) => verdict.status === "unknown");
  if (unknown.length) throw new CannotScore(`${id} is unknown: ${unknown.map((verdict) => verdict.note).join("; ")}`);
  if (!verdicts.some((verdict) => verdict.status === "pass")) throw new CannotScore(`${id} is not applicable on every subject`);
  return count(1, 1, lines);
}

export const rubricRow: RowScorer = async (ctx, row) => {
  const tier = (/--tier (stage|merge|nightly)\b/.exec((row as GateRow & { command?: string }).command ?? "")?.[1] ?? "merge") as Tier;
  return rubricMeasure(row.id, await rubricVerdicts(ctx, row.id as CriterionId, tier));
};

// ------------------------------------------------------------------------------------------------
// Rows whose data does not exist yet: each says what is missing.

const sitesPending = (ctx: ScorerContext, what: string): never => {
  const sites = readDocsSites(ctx.inputs.dataDir);
  if (!sites) throw new CannotScore(`bench/data/corpus/docs-sites.lock.json does not exist; ${what}`);
  const pending = pendingSites(sites.sites);
  if (pending.length) throw new CannotScore(`${pending.length} of ${sites.sites.length} docs-site snapshots are not taken (${pending.join(", ")}; design D8, outside the repository); ${what}`);
  throw new CannotScore(`the snapshots are taken but no scorer runs them yet; ${what}`);
};
const absent = (path: string, why: string): RowScorer => async (ctx) => {
  if (!existsSync(join(ctx.inputs.dataDir, path))) throw new CannotScore(`bench/data/${path} does not exist: ${why}`);
  throw new CannotScore(`bench/data/${path} exists but no scorer reads it yet; add one in bench/gates/pr9.ts`);
};

export const PR9_SCORERS: Record<string, RowScorer> = {
  "surfaces-audited": surfacesAudited,
  "surface-finding-precision": surfaceFindingPrecision,
  "surface-known-items": surfaceKnownItems,
  "blame-accuracy": blameAccuracy,
  "blame-accuracy-heldout": blameAccuracyHeldout,
  "blame-on-ties": blameOnTies,
  "extraction-recall": async (ctx) => {
    if (!existsSync(join(ctx.inputs.labelsDir, "wire", "docs", "extraction.json"))) sitesPending(ctx, "and bench/data/labels/wire/docs/extraction.json (20 hand-counted pages per site) is not written");
    return sitesPending(ctx, "extraction recall reads them");
  },
  "judged-share": async (ctx) => sitesPending(ctx, "counts.judgedShare is read from a docs-check run on each"),
  "markdoc-fences": absent("corpus/docs/stripe-markdoc", "no recorded Stripe API page is committed (stage M, cut X8)"),
  "docs-plants-executed": docsPlantsExecuted,
  "docs-plants-static": docsPlantsStatic,
  "docs-plants-controls": docsPlantsControls,
  "docs-false-errors": absent("labels/wire/docs/blocks300.json", "the 300-block sample is not drawn or labeled yet (design 7.2 G9-10)"),
  "static-high-severity": absent("labels/wire/docs/blocks300.json", "G9-11 reads the G9-10 run over the 300-block sample, which is not drawn yet"),
  "jotform-samples-found": jotformSamplesFound,
  "jotform-samples-false": jotformSamplesFalse,
  "gold-drift": absent("labels/wire/docs/gold-drift.json", "the five gold items (stripe-go README lines 73, 83, 188, 391, the Vercel SDK README import) are not labeled yet"),
  "foreign-host-findings": async (ctx) => sitesPending(ctx, "G9-14 runs on the Resend snapshot"),
  "hosted-mcp": hostedMcp,
  "docs-speed-cold": async (ctx) => noPerf(ctx),
  "docs-speed-warm": async (ctx) => noPerf(ctx),
  "docs-speed-rss": async (ctx) => noPerf(ctx),
  "docs-determinism": async (ctx) => sitesPending(ctx, "G9-17 compares two runs on one snapshot"),
  "rubric-row": rubricRow,
};

function noPerf(ctx: ScorerContext): never {
  const budgets = join(ctx.inputs.dataDir, "budgets.json");
  const listed = existsSync(budgets) && readFileSync(budgets, "utf8").includes('"docs-5000"');
  throw new CannotScore(listed ? "perf budget docs-5000 is listed but no scorer reads its result yet" : "no perf budget docs-5000 in bench/data/budgets.json: the 5,000-page synthetic site and its script are not committed (design 7.2 G9-16)");
}
