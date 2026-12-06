// G7-15 (design-pr7.md 9.3): a full generate on Stripe, its peak RSS, and the MCP or agent files it
// writes twice. G7-16: the perf budgets whose anchor is due at PR 7, as bench perf last recorded them.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { listFiles } from "../../core/paths.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { count, lastLines } from "../pr6/context.js";
import type { Pr7Context } from "./context.js";

interface GenerateRun {
  specId: string;
  out: string;
  wallS: number;
  rssMb?: number;
  exit: number | null;
  why?: string;
}

/** One timed `generate <spec> --out <dir>` with the product's defaults, once per spec per check. */
function measureGenerate(ctx: Pr7Context, specId: string): Promise<GenerateRun> {
  return ctx.once(`generate:${specId}`, async () => {
    const given = ctx.inputs.kitDirs?.[specId];
    if (given) throw new CannotScore(`--kit-dir ${specId} is a tree, not a generate run: G7-15 times the generate itself`);
    const spec = await ctx.spec(specId);
    const tool = ctx.tool();
    const dir = ctx.scratch(`generate-${specId}`);
    const out = join(dir, "kit");
    ctx.log(`timing generate ${specId}`);
    const result = await tool.run("generate", [spec, "--out", out], { cwd: dir, env: ctx.childEnv(dir), timeoutMs: 3_600_000, measureRss: true });
    const run: GenerateRun = { specId, out, wallS: result.ms / 1000, exit: result.timedOut ? null : result.exit, ...(result.rssMb !== undefined ? { rssMb: result.rssMb } : {}) };
    if (run.exit !== 0) run.why = result.timedOut ? "timed out after 60 minutes" : `exit ${result.exit}: ${lastLines(result.stderr)}`;
    return run;
  });
}

const MIN_TWICE_BYTES = 1_000_000;
/** The agent surface files: the table, the MCP entry and snapshots, any path naming mcp. */
const AGENT_FILE = /(^|\/)(agent|mcp)(\/|$)|mcp/i;

export interface TwiceGroup {
  files: string[];
  bytes: number;
  why: "identical" | "same stem";
}

/** MCP or agent files of at least 1 MB that exist twice: byte-identical, or one stem at two paths within 10 percent in size. */
export function writtenTwice(kitDir: string): TwiceGroup[] {
  const big = listFiles(kitDir, (rel) => /(^|\/)node_modules(\/|$)/.test(rel))
    .filter((rel) => AGENT_FILE.test(rel))
    .map((rel) => ({ rel, bytes: statSync(join(kitDir, rel)).size }))
    .filter((file) => file.bytes >= MIN_TWICE_BYTES);
  const groups: TwiceGroup[] = [];
  const used = new Set<string>();
  const hash = (rel: string): string => createHash("sha256").update(readFileSync(join(kitDir, rel))).digest("hex");
  const byHash = new Map<string, string[]>();
  for (const file of big) {
    const digest = hash(file.rel);
    byHash.set(digest, [...(byHash.get(digest) ?? []), file.rel]);
  }
  for (const files of byHash.values()) {
    if (files.length < 2) continue;
    files.forEach((file) => used.add(file));
    groups.push({ files, bytes: statSync(join(kitDir, files[0]!)).size, why: "identical" });
  }
  const stem = (rel: string): string => basename(rel).replace(/(\.d)?\.[cm]?[jt]s$|\.json$/, "");
  const byStem = new Map<string, typeof big>();
  for (const file of big.filter((entry) => !used.has(entry.rel))) {
    const key = stem(file.rel);
    byStem.set(key, [...(byStem.get(key) ?? []), file]);
  }
  for (const files of byStem.values()) {
    if (files.length < 2) continue;
    const sizes = files.map((file) => file.bytes);
    if (Math.min(...sizes) / Math.max(...sizes) < 0.9) continue;
    groups.push({ files: files.map((file) => file.rel), bytes: Math.max(...sizes), why: "same stem" });
  }
  return groups;
}

/** G7-15: peak RSS in MB of the Stripe generate, or the files it writes twice. */
export function stripeRow(metric: "rss" | "twice") {
  return async (ctx: Pr7Context): Promise<OrgMeasure> => {
    const run = await measureGenerate(ctx, ctx.oneKit("stripe"));
    const line: MeasureLine = { key: run.specId, n: 1, value: Number(run.wallS.toFixed(1)), detail: `${run.wallS.toFixed(1)} s, peak RSS ${run.rssMb ?? "unmeasured"} MB, exit ${run.exit}${run.why ? `; ${run.why}` : ""}` };
    if (run.exit !== 0) return count(Number.NaN, [line], [`generate stripe did not finish clean (${run.why}): not met`]);
    if (metric === "rss") {
      if (run.rssMb === undefined) return count(Number.NaN, [line], ["peak RSS was not measured (/usr/bin/time is needed): not met"]);
      return count(run.rssMb, [line], []);
    }
    const groups = writtenTwice(run.out);
    return count(groups.length, [line, ...groups.map((group) => ({ key: group.files.join(" and "), n: group.files.length, detail: `${(group.bytes / 1e6).toFixed(1)} MB, ${group.why}` }))], [`MCP or agent files of at least ${MIN_TWICE_BYTES / 1e6} MB present twice`]);
  };
}

// ------------------------------------------------------------------------------------------------
// G7-16: budgets generate-* whose anchor is due at PR 7, head over anchor fa44b9b, as bench perf last
// recorded them for this commit (<cache>/last-perf.json, written by bench/perf/budget.ts recordPerf).

interface BudgetView {
  id: string;
  anchor?: { commit?: string; maxRatio?: number; dueAtPr?: number };
}
interface RecordedPerf {
  budget: string;
  commit?: string;
  headVsAnchor?: { ratio: number; low: number; high: number };
  note?: string;
}

export async function perfDue(ctx: Pr7Context): Promise<OrgMeasure> {
  const budgetsPath = join(ctx.inputs.repoRoot, "bench", "data", "budgets.json");
  const budgets = (JSON.parse(readFileSync(budgetsPath, "utf8")) as { budgets: BudgetView[] }).budgets.filter((budget) => budget.id.startsWith("generate-") && budget.anchor?.dueAtPr === 7);
  if (!budgets.length) throw new CannotScore("bench/data/budgets.json has no generate-* budget due at PR 7");
  const path = join(ctx.inputs.cacheDir, "last-perf.json");
  const ids = budgets.map((budget) => budget.id);
  if (!existsSync(path)) throw new CannotScore(`not measured: no ${path}; run pnpm bench perf ${ids.map((id) => `--budget ${id}`).join(" ")} --pr 7 first`);
  const recorded = JSON.parse(readFileSync(path, "utf8")) as RecordedPerf[];
  const head = ctx.head();
  const lines: MeasureLine[] = [];
  let worst = 0;
  for (const id of ids) {
    const entry = recorded.find((item) => item.budget === id);
    if (!entry) throw new CannotScore(`not measured: ${path} has no ${id} entry`);
    if (entry.commit !== head) throw new CannotScore(`not measured: the ${id} entry is for ${entry.commit?.slice(0, 9) ?? "no commit"}, not this head ${head.slice(0, 9)}; run bench perf again`);
    if (!entry.headVsAnchor) throw new CannotScore(`not measured: ${id} has no head over anchor ratio (${entry.note ?? "no note"})`);
    worst = Math.max(worst, entry.headVsAnchor.ratio);
    lines.push({ key: id, n: 1, value: entry.headVsAnchor.ratio, detail: `95% ${entry.headVsAnchor.low} to ${entry.headVsAnchor.high}; ${entry.note ?? ""}` });
  }
  return count(worst, lines, []);
}
