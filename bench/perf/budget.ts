// Perf budgets (bench/data/budgets.json) and the run (design 4.6, PLAN section 3):
// Rule 1: no PR slower than the stacked head it builds on (head vs base; the 95% interval of the
// paired ratio wholly above 1 is "slower", with no per-PR tolerance, because tolerances compound).
// Rule 2: an absolute budget of maxRatio times anchor fa44b9b on the same command, due at a named PR.
// Merge tier only; never a stage-tier gate.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Tier } from "../core/criterion.js";
import { ensureSpec } from "../core/kits.js";
import { dataPath } from "../core/paths.js";
import { runProcess } from "../core/proc.js";
import type { BenchEnv, OwnerPr } from "../core/types.js";
import { pairedRatio, roundOrder, type PerfSample, type PerfSide } from "./ab.js";

export interface PerfBudget {
  id: string;
  /** Lockstep CLI arguments; {spec} and {out} are filled. */
  command: string[];
  specId: string;
  rounds: number;
  /** One untimed run per side first (file cache, compile cache). */
  warmup: boolean;
  /** Tiers that run this budget. */
  tiers: Tier[];
  anchor: { commit: string; maxRatio: number; dueAtPr: OwnerPr };
  absolute?: { wallS?: number; rssMb?: number };
}
export interface BudgetsFile {
  schema: "bench.budgets/v1";
  /** The stacked head this PR builds on (rule 1). */
  base: string;
  anchor: string;
  budgets: PerfBudget[];
}

export interface RatioResult {
  ratio: number;
  low: number;
  high: number;
}
export interface PerfResult {
  budget: string;
  headVsBase?: RatioResult & { slower: boolean };
  headVsAnchor?: RatioResult & { within: boolean; due: boolean };
  /** Peak RSS, same pairing. Reported, not gated (no memory budget is due in PR 1). */
  rss?: { headVsBase?: RatioResult; headVsAnchor?: RatioResult; headMb: number };
  samples: PerfSample[];
  ok: boolean;
  note: string;
}

export function loadBudgets(root?: string): BudgetsFile {
  const path = dataPath("budgets.json", root);
  const file = JSON.parse(readFileSync(path, "utf8")) as BudgetsFile;
  if (file.schema !== "bench.budgets/v1") throw new Error(`${path}: schema is not bench.budgets/v1`);
  return file;
}

async function sample(cli: string, budget: PerfBudget, spec: string, work: string): Promise<{ wallS: number; rssMb: number; exit: number | null }> {
  const dir = mkdtempSync(join(work, "s-"));
  const cwd = join(dir, "cwd");
  mkdirSync(cwd, { recursive: true });
  const args = budget.command.map((arg) => arg.replaceAll("{spec}", spec).replaceAll("{out}", join(dir, "out")));
  try {
    const run = await runProcess(process.execPath, [cli, ...args], { cwd, env: { TMPDIR: dir }, timeoutMs: 900_000, measureRss: true, maxBytes: 1024 * 1024 });
    return { wallS: run.ms / 1000, rssMb: run.rssMb ?? 0, exit: run.timedOut ? null : run.exit };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface PerfOptions {
  /** The PR being judged, for rule 2's due date. "unknown" (the default) treats rule 2 as due: fail closed. */
  pr?: OwnerPr | "unknown";
  /** Override every budget's round count. */
  rounds?: number;
  log?: (line: string) => void;
}

const ratio = (value: { ratio: number; low: number; high: number }): RatioResult => ({ ratio: Number(value.ratio.toFixed(3)), low: Number(value.low.toFixed(3)), high: Number(value.high.toFixed(3)) });

export async function runPerf(budgets: readonly PerfBudget[], sides: { head: string; base?: string; anchor?: string }, env: BenchEnv, options: PerfOptions = {}): Promise<PerfResult[]> {
  const log = options.log ?? (() => undefined);
  const pr = options.pr ?? "unknown";
  const work = join(env.cacheDir, "perf", `${Date.now()}-${process.pid}`);
  mkdirSync(work, { recursive: true });
  const results: PerfResult[] = [];
  try {
    for (const budget of budgets) {
      let spec: string;
      try {
        spec = await ensureSpec(budget.specId, env.cacheDir, env.repoRoot);
      } catch (error) {
        results.push({ budget: budget.id, samples: [], ok: false, note: `spec ${budget.specId} unavailable: ${error instanceof Error ? error.message : String(error)}` });
        continue;
      }
      const present = (["base", "head", "anchor"] as PerfSide[]).filter((side) => sides[side] && existsSync(sides[side]!));
      const samples: PerfSample[] = [];
      if (budget.warmup) for (const side of present) await sample(sides[side]!, budget, spec, work);
      const rounds = options.rounds ?? budget.rounds;
      for (let round = 0; round < rounds; round += 1) {
        for (const side of roundOrder(present, round)) {
          const measured = await sample(sides[side]!, budget, spec, work);
          samples.push({ side, round, ...measured });
          log(`perf ${budget.id} round ${round + 1}/${rounds} ${side}: ${measured.wallS.toFixed(2)} s, ${measured.rssMb} MB, exit ${measured.exit}`);
        }
      }
      const of = (side: PerfSide) => samples.filter((entry) => entry.side === side && entry.exit === 0);
      const failed = samples.filter((entry) => entry.exit !== 0);
      const head = of("head");
      const result: PerfResult = { budget: budget.id, samples, ok: true, note: "" };
      const notes: string[] = [];
      if (failed.some((entry) => entry.side === "head")) {
        result.ok = false;
        notes.push(`head exited ${failed.find((entry) => entry.side === "head")!.exit}`);
      }
      // A side that is missing or never ran clean cannot hold its rule: fail closed, never skip.
      if (!sides.base || of("base").length === 0) {
        result.ok = false;
        notes.push(`rule 1 not checked: the base ${sides.base ? "never ran clean" : "did not build"}`);
      }
      if (!sides.anchor || of("anchor").length === 0) {
        result.ok = false;
        notes.push(`rule 2 not checked: the anchor ${sides.anchor ? "never ran clean" : "did not build"}`);
      }
      if (sides.base && of("base").length && head.length) {
        const wall = pairedRatio(of("base"), head);
        result.headVsBase = { ...ratio(wall), slower: wall.low > 1 };
        if (result.headVsBase.slower) {
          result.ok = false;
          notes.push(`rule 1: head is slower than base (${wall.ratio.toFixed(2)}x, 95% ${wall.low.toFixed(2)} to ${wall.high.toFixed(2)})`);
        } else notes.push(`rule 1 holds: ${wall.ratio.toFixed(2)}x base (95% ${wall.low.toFixed(2)} to ${wall.high.toFixed(2)})`);
      }
      if (sides.anchor && of("anchor").length && head.length) {
        const wall = pairedRatio(of("anchor"), head);
        const due = pr === "unknown" || pr >= budget.anchor.dueAtPr;
        result.headVsAnchor = { ...ratio(wall), within: wall.ratio <= budget.anchor.maxRatio, due };
        if (!result.headVsAnchor.within && due) result.ok = false;
        notes.push(`rule 2 ${result.headVsAnchor.within ? "holds" : due ? "FAILS" : "red, not due"}: ${wall.ratio.toFixed(2)}x anchor ${budget.anchor.commit} (budget ${budget.anchor.maxRatio}x, due at PR ${budget.anchor.dueAtPr}${pr === "unknown" ? "; the PR is unknown, so it is treated as due" : `; this is PR ${pr}`})`);
      }
      if (head.length) {
        const rss = (entry: PerfSample) => entry.rssMb;
        const headMb = Math.max(...head.map(rss));
        result.rss = {
          headMb,
          ...(of("base").length && head.every((entry) => entry.rssMb > 0) ? { headVsBase: ratio(pairedRatio(of("base"), head, rss)) } : {}),
          ...(of("anchor").length && head.every((entry) => entry.rssMb > 0) ? { headVsAnchor: ratio(pairedRatio(of("anchor"), head, rss)) } : {}),
        };
        if (budget.absolute?.rssMb !== undefined && headMb > budget.absolute.rssMb) notes.push(`peak RSS ${headMb} MB is above ${budget.absolute.rssMb} MB (reported)`);
      }
      result.note = notes.join("; ") || "no comparison: a side is missing";
      results.push(result);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  recordPerf(results, env);
  return results;
}

/**
 * <cache>/last-perf.json, which AR-02 reads (budget, headVsAnchor.ratio, headVsAnchor.within). A run
 * replaces the entries of the budgets it ran and keeps the others (a merge run does not erase the
 * nightly GitHub budget).
 */
export function recordPerf(results: readonly PerfResult[], env: Pick<BenchEnv, "cacheDir" | "commit">): void {
  mkdirSync(env.cacheDir, { recursive: true });
  const path = join(env.cacheDir, "last-perf.json");
  const previous = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Array<PerfResult & { at?: string; commit?: string }>) : [];
  const at = new Date().toISOString();
  const fresh = results.map((result) => ({ ...result, at, commit: env.commit }));
  const kept = previous.filter((entry) => !results.some((result) => result.budget === entry.budget));
  writeFileSync(path, `${JSON.stringify([...kept, ...fresh], null, 2)}\n`);
}

export function formatPerf(results: readonly PerfResult[]): string {
  const lines = ["bench perf (paired interleaved A/B; wall ratios are head over the other side)", ""];
  for (const result of results) {
    lines.push(`${result.ok ? "ok  " : "RED "} ${result.budget}: ${result.note}`);
    if (result.rss) lines.push(`     peak RSS head ${result.rss.headMb} MB${result.rss.headVsBase ? `, ${result.rss.headVsBase.ratio}x base` : ""}${result.rss.headVsAnchor ? `, ${result.rss.headVsAnchor.ratio}x anchor` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}
