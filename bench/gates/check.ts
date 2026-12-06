// The PR gate checker (design-pr2.md 8.2): reads a gate file (bench/data/gates/pr<N>.json), runs the
// named scorer of each row, compares the measure with the row's op and value, and prints one line per
// row. Replays of the committed org snapshots run once per check and are shared by every row.
// Exit: 0 every computed row is met; 1 a row is not met; 2 nothing is not met but a row cannot run.
// A founder row is reported and never computed, so it never sets the exit code.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wilson, type Interval } from "../../src/stats/index.js";
import { sha256 } from "../core/paths.js";
import { runProcess } from "../core/proc.js";
import { cliToolRunner } from "../core/tools.js";
import {
  CannotScore,
  loadKnownDriftArtifact,
  loadOrgLabels,
  readStoreIndex,
  registryAnswers,
  replaySnapshots,
  replaysByOrg,
  sampleShownFacts,
  scoreCanaries,
  scoreClassification,
  scoreContradictedOrgs,
  scoreCrashes,
  scoreDiscovery,
  scoreFactPrecision,
  scoreInstall,
  scoreKnownDrift,
  scoreProbe,
  scoreRegistry,
  scoreRegrade,
  scoreSpeed,
  STORE_INDEX,
  type FactSample,
  type MeasureLine,
  type OrgLabels,
  type OrgMeasure,
  type OrgReplay,
  type OrgReplays,
  type OrgStoreIndex,
} from "../truth/tools/org.js";
import { PR10_SCORERS } from "./pr10.js";
import { PR9_SCORERS } from "./pr9.js";

export type GateOp = ">=" | "<=" | "==";
export interface GateRow {
  id: string;
  dataset: string;
  scorer: string;
  metric: string;
  op: GateOp;
  value: number;
  per?: "stratum";
  today: string;
  note: string;
}
export interface GateFile {
  schema: "bench.gates/v1";
  pr: number;
  rows: GateRow[];
}

export function readGateFile(path: string): GateFile {
  if (!existsSync(path)) throw new CannotScore(`no gate file ${path}`);
  const file = JSON.parse(readFileSync(path, "utf8")) as Partial<GateFile>;
  if (file.schema !== "bench.gates/v1" || !Array.isArray(file.rows)) throw new Error(`${path}: not a bench.gates/v1 file`);
  for (const row of file.rows) {
    if (!row.id || !row.scorer || !["<=", ">=", "=="].includes(row.op) || typeof row.value !== "number") throw new Error(`${path}: row ${row.id ?? "?"} needs id, scorer, op (>=, <= or ==) and a numeric value`);
  }
  return file as GateFile;
}

export interface GateInputs {
  /** The repository whose test/security-canaries.test.ts G2-09 runs. */
  repoRoot: string;
  /** dist/src/cli.js of the build under test. */
  lockstepCli: string;
  storeDir: string;
  labelsDir: string;
  /** bench/data: corpus/known-drift-artifact.json, corpus/org-probe, corpus/org-speed. */
  dataDir: string;
  /** release/smoke.sh --json output, for G2-13. */
  smoke?: string;
  /** Replays run at the same time. Default 4. */
  concurrency?: number;
  /** Runs the canary tests and returns vitest's json report. Default: pnpm exec vitest in repoRoot. */
  canaries?: () => Promise<unknown>;
  log?: (line: string) => void;
}

export type GateStatus = "met" | "not-met" | "cannot-run" | "founder";
export interface GateResult {
  row: GateRow;
  status: GateStatus;
  measure?: OrgMeasure;
  /** Why it cannot run, for cannot-run. */
  why?: string;
}

/** What the rows of one check share: labels, the index and one pass of replays, each read when first asked. */
class GateContext {
  private labelsMemo?: OrgLabels;
  private indexMemo?: OrgStoreIndex;
  private replaysMemo?: Promise<OrgReplay[]>;
  private scratch?: string;
  private readonly memos = new Map<string, Promise<unknown>>();

  constructor(readonly inputs: GateInputs) {}

  /** A value the rows of one check share (a clone, a CLI run, a criterion run), made once per key. */
  memo<T>(key: string, make: () => Promise<T>): Promise<T> {
    let value = this.memos.get(key) as Promise<T> | undefined;
    if (!value) {
      value = make();
      this.memos.set(key, value);
    }
    return value;
  }

  labels(): OrgLabels {
    this.labelsMemo ??= (() => {
      try {
        return loadOrgLabels(this.inputs.labelsDir);
      } catch (error) {
        throw new CannotScore(error instanceof Error ? error.message : String(error));
      }
    })();
    return this.labelsMemo;
  }

  index(): OrgStoreIndex {
    if (this.indexMemo) return this.indexMemo;
    const index = readStoreIndex(this.inputs.storeDir);
    if (!index) throw new CannotScore(`no ${STORE_INDEX} in ${this.inputs.storeDir} (the snapshot stage writes it)`);
    if (!index.entries.length) throw new CannotScore(`${join(this.inputs.storeDir, STORE_INDEX)} lists no snapshot`);
    this.indexMemo = index;
    return index;
  }

  indexOrUndefined(): OrgStoreIndex | undefined {
    try {
      return this.index();
    } catch (error) {
      if (error instanceof CannotScore) return undefined;
      throw error;
    }
  }

  replays(): Promise<OrgReplay[]> {
    if (this.replaysMemo) return this.replaysMemo;
    const index = this.index();
    if (!existsSync(this.inputs.lockstepCli)) throw new CannotScore(`no build at ${this.inputs.lockstepCli} (pnpm build)`);
    // Each replay gets an empty cache and temp dir, so nothing of the machine's cache is read.
    this.scratch = mkdtempSync(join(tmpdir(), "lockstep-gate-"));
    const tool = cliToolRunner(this.inputs.lockstepCli, { cwd: this.scratch });
    const env = { XDG_CACHE_HOME: join(this.scratch, "cache"), TMPDIR: join(this.scratch, "tmp") };
    mkdirSync(env.TMPDIR, { recursive: true });
    this.inputs.log?.(`replaying ${index.entries.length} snapshots with ${this.inputs.lockstepCli}`);
    this.replaysMemo = replaySnapshots((args) => tool.run("org", args, { env, timeoutMs: 300_000 }), this.inputs.storeDir, index.entries, this.inputs.concurrency ?? 4);
    return this.replaysMemo;
  }

  async byOrg(): Promise<Map<string, OrgReplays>> {
    return replaysByOrg(await this.replays());
  }

  dispose(): void {
    if (this.scratch) rmSync(this.scratch, { recursive: true, force: true });
  }
}

async function defaultCanaries(repoRoot: string): Promise<unknown> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-canaries-"));
  try {
    const out = join(dir, "vitest.json");
    const result = await runProcess("pnpm", ["exec", "vitest", "run", "test/security-canaries.test.ts", "--reporter=json", `--outputFile=${out}`], { cwd: repoRoot, timeoutMs: 900_000 });
    if (!existsSync(out)) throw new CannotScore(`vitest wrote no report (exit ${result.exit}): ${result.stderr.trim().split("\n").slice(-3).join(" ")}`);
    return JSON.parse(readFileSync(out, "utf8")) as unknown;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type Scorer = (ctx: GateContext, row: GateRow) => Promise<OrgMeasure>;
export const SCORERS: Record<string, Scorer> = {
  discovery: async (ctx) => scoreDiscovery(ctx.labels(), await ctx.byOrg()),
  classification: async (ctx) => scoreClassification(ctx.labels(), await ctx.byOrg()),
  regrade: async (ctx) => scoreRegrade(ctx.labels(), await ctx.byOrg()),
  registry: async (ctx) => scoreRegistry(ctx.labels(), registryAnswers(await ctx.replays(), ctx.inputs.storeDir)),
  "fact-precision": async (ctx) => {
    const labels = ctx.labels();
    if (!labels.facts) return scoreFactPrecision(labels, []);
    return scoreFactPrecision(labels, await ctx.replays());
  },
  "contradicted-orgs": async (ctx) => scoreContradictedOrgs(ctx.labels(), await ctx.replays()),
  "known-drift": async (ctx) => scoreKnownDrift(loadKnownDriftArtifact(join(ctx.inputs.dataDir, "corpus", "known-drift-artifact.json"), ctx.labels()), await ctx.byOrg()),
  probe: async (ctx) => scoreProbe(ctx.labels(), join(ctx.inputs.dataDir, "corpus", "org-probe", "jotform.json")),
  canaries: async (ctx) => scoreCanaries(await (ctx.inputs.canaries ?? (() => defaultCanaries(ctx.inputs.repoRoot)))()),
  "speed-facts": async (ctx) => scoreSpeed(ctx.inputs.dataDir, "facts", ctx.indexOrUndefined()),
  "speed-artifacts": async (ctx) => scoreSpeed(ctx.inputs.dataDir, "artifacts", ctx.indexOrUndefined()),
  crashes: async (ctx) => scoreCrashes(ctx.index(), await ctx.replays()),
  install: async (ctx) => scoreInstall(ctx.inputs.smoke, ctx.inputs.repoRoot),
  // PR 9 (bench/gates/pr9.ts): one scorer per row name of bench/data/gates/pr9.json.
  ...PR9_SCORERS,
  // PR 10 (bench/gates/pr10.ts): one scorer per row name of bench/data/gates/pr10.json.
  ...PR10_SCORERS,
};

export function compare(op: GateOp, measured: number, value: number): boolean {
  if (!Number.isFinite(measured)) return false;
  return op === ">=" ? measured >= value : op === "<=" ? measured <= value : measured === value;
}

/** The number a line is compared with: its proportion, or its value. */
const lineNumber = (line: MeasureLine): number => (line.successes !== undefined ? (line.n ? line.successes / line.n : Number.NaN) : (line.value ?? line.n));

export function judge(row: GateRow, measure: OrgMeasure): boolean {
  if (row.per === "stratum") {
    const strata = measure.lines.filter((line) => line.stratum);
    return strata.length > 0 && strata.every((line) => line.n > 0 && compare(row.op, lineNumber(line), row.value));
  }
  if (measure.unit === "proportion" && !measure.n) return false;
  return compare(row.op, measure.value, row.value);
}

/** Runs the rows (all, or the ids given) in file order. */
export async function checkGates(file: GateFile, ids: readonly string[] | "all", inputs: GateInputs): Promise<GateResult[]> {
  const unknown = ids === "all" ? [] : ids.filter((id) => !file.rows.some((row) => row.id === id));
  if (unknown.length) throw new Error(`no gate row ${unknown.join(", ")} in PR ${file.pr} (rows: ${file.rows.map((row) => row.id).join(", ")})`);
  const rows = ids === "all" ? file.rows : file.rows.filter((row) => ids.includes(row.id));
  const ctx = new GateContext(inputs);
  const results: GateResult[] = [];
  try {
    for (const row of rows) {
      if (row.scorer === "founder") {
        results.push({ row, status: "founder" });
        continue;
      }
      const scorer = SCORERS[row.scorer];
      if (!scorer) {
        results.push({ row, status: "cannot-run", why: `no scorer named ${row.scorer}` });
        continue;
      }
      inputs.log?.(`${row.id}: ${row.scorer}`);
      try {
        const measure = await scorer(ctx, row);
        results.push({ row, status: judge(row, measure) ? "met" : "not-met", measure });
      } catch (error) {
        if (!(error instanceof CannotScore)) throw error;
        results.push({ row, status: "cannot-run", why: error.message });
      }
    }
  } finally {
    ctx.dispose();
  }
  return results;
}

export function gateExit(results: readonly GateResult[]): 0 | 1 | 2 {
  if (results.some((result) => result.status === "not-met")) return 1;
  if (results.some((result) => result.status === "cannot-run")) return 2;
  return 0;
}

const pct = (value: number): string => (Number.isFinite(value) ? value.toFixed(3) : "n/a");
const intervalText = (interval: Interval): string => `[${interval.lower.toFixed(3)}, ${interval.upper.toFixed(3)}]`;

function intervalOf(successes: number | undefined, n: number | undefined): Interval | undefined {
  return successes !== undefined && n !== undefined && n > 0 && successes <= n ? wilson(successes, n) : undefined;
}

function measuredText(measure: OrgMeasure): string {
  if (measure.unit === "proportion") {
    const interval = intervalOf(measure.successes, measure.n);
    return `${pct(measure.value)} (${measure.successes ?? 0} of ${measure.n ?? 0})${interval ? ` Wilson ${intervalText(interval)}` : ""}`;
  }
  if (measure.unit === "ms") return `${Math.round(measure.value)} ms`;
  return `${measure.value}${measure.n !== undefined ? ` of ${measure.n}` : ""}`;
}

function lineText(line: MeasureLine): string {
  const body =
    line.successes !== undefined
      ? `${line.successes} of ${line.n}${line.n ? ` (${pct(line.successes / line.n)}) Wilson ${intervalText(wilson(line.successes, line.n))}` : ""}`
      : line.value !== undefined
        ? `${Math.round(line.value)} (n ${line.n})`
        : `${line.n}`;
  return `${line.key}: ${body}${line.detail ? `; ${line.detail}` : ""}`;
}

/** One line per row, then indented lines for the strata, the held-out orgs and the notes. */
export function formatGateResult(result: GateResult): string[] {
  const { row } = result;
  const required = `${row.op} ${row.value}${row.per === "stratum" ? " on each stratum" : ""}`;
  if (result.status === "founder") return [`${row.id} ${row.scorer}: founder-run, not computed by bench; required ${required} (${row.metric})`];
  if (result.status === "cannot-run") return [`${row.id} ${row.scorer}: CANNOT RUN, required ${required}: ${result.why}`];
  const measure = result.measure!;
  const out = [`${row.id} ${row.scorer}: measured ${measuredText(measure)}, required ${required}, n ${measure.n ?? measure.lines.length}: ${result.status === "met" ? "met" : "NOT MET"}`];
  for (const line of measure.lines) out.push(`  ${line.stratum && row.per === "stratum" ? "* " : ""}${lineText(line)}`);
  for (const note of measure.notes) out.push(`  note: ${note}`);
  return out;
}

export function gateJson(pr: number, inputs: Pick<GateInputs, "lockstepCli" | "storeDir">, results: readonly GateResult[]): unknown {
  return {
    schema: "bench.gate-run/v1",
    pr,
    lockstep: inputs.lockstepCli,
    store: inputs.storeDir,
    exit: gateExit(results),
    rows: results.map((result) => ({
      id: result.row.id,
      scorer: result.row.scorer,
      status: result.status,
      required: { op: result.row.op, value: result.row.value, ...(result.row.per ? { per: result.row.per } : {}) },
      ...(result.why ? { why: result.why } : {}),
      ...(result.measure
        ? {
            measured: result.measure.value,
            unit: result.measure.unit,
            ...(result.measure.n !== undefined ? { n: result.measure.n } : {}),
            ...(result.measure.successes !== undefined ? { successes: result.measure.successes } : {}),
            ...(result.measure.unit === "proportion" && intervalOf(result.measure.successes, result.measure.n) ? { wilson: intervalOf(result.measure.successes, result.measure.n) } : {}),
            lines: result.measure.lines,
            notes: result.measure.notes,
          }
        : {}),
    })),
  };
}

/** sample-facts: replays every snapshot and draws `total` shown facts by kind and stratum with the seed. */
export async function sampleFacts(inputs: GateInputs, seed: string, total: number): Promise<FactSample> {
  const ctx = new GateContext(inputs);
  try {
    const index = ctx.index();
    const replays = await ctx.replays();
    const failed = replays.filter((replay) => !replay.doc);
    if (failed.length) inputs.log?.(`${failed.length} snapshots gave no report: ${failed.slice(0, 5).map((replay) => `${replay.entry.file} (${replay.problem})`).join(", ")}`);
    return sampleShownFacts(replays, index, sha256(readFileSync(join(inputs.storeDir, STORE_INDEX))), seed, total);
  } finally {
    ctx.dispose();
  }
}
