// Gate rows that time the build under test (design-pr6.md 9.5): G6-06 GitHub generate, G6-07 the
// anchor ratio of PR 1's perf budgets, G6-09 Stripe and Cloudflare size, G6-10 Python import CPU.
// Every generate is `node <cli> generate` through the ToolRunner with peak RSS from proc.ts.
import { cpSync, existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ensureSpec, SpecNotPinned } from "../../core/kits.js";
import { listFiles } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { count, lastLines, type Pr6Context } from "./context.js";
import { pythonPackageDir } from "./kits.js";

interface GenerateMeasure {
  specId: string;
  wallS: number;
  rssMb?: number;
  exit: number | null;
  /** The longest emitted source file (sdk, Python package, go), relative to the kit. */
  largest?: { file: string; lines: number };
  why?: string;
}

const SOURCE_FILE = /\.(ts|mts|py|go)$/;
const NOT_EMITTED_SOURCE = /(^|\/)(node_modules|dist|\.bench[^/]*)(\/|$)/;

function largestFile(dir: string): { file: string; lines: number } | undefined {
  let best: { file: string; lines: number } | undefined;
  for (const path of listFiles(dir, (rel) => NOT_EMITTED_SOURCE.test(rel))) {
    if (!SOURCE_FILE.test(path)) continue;
    const text = readFileSync(join(dir, path), "utf8");
    const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
    if (!best || lines > best.lines) best = { file: path, lines };
  }
  return best;
}

/** One timed `generate <spec> --out <dir>` with the product's default gates, once per spec per check. */
export function measureGenerate(ctx: Pr6Context, specId: string): Promise<GenerateMeasure> {
  return ctx.once(`generate:${specId}`, async () => {
    let spec: string;
    try {
      spec = await ensureSpec(specId, ctx.inputs.cacheDir, ctx.inputs.repoRoot);
    } catch (error) {
      if (error instanceof SpecNotPinned) throw new CannotScore(`spec ${specId}: ${error.message}`);
      throw error;
    }
    const dir = ctx.scratch(`generate-${specId}`);
    const out = join(dir, "kit");
    ctx.log(`timing generate ${specId}`);
    const result = await ctx.tool.run("generate", [spec, "--out", out], { cwd: dir, env: ctx.childEnv(dir), timeoutMs: 1_800_000, measureRss: true });
    const measure: GenerateMeasure = { specId, wallS: result.ms / 1000, exit: result.timedOut ? null : result.exit, ...(result.rssMb !== undefined ? { rssMb: result.rssMb } : {}) };
    if (measure.exit !== 0) measure.why = result.timedOut ? "timed out after 30 minutes" : `exit ${result.exit}: ${lastLines(result.stderr)}`;
    if (existsSync(out)) {
      const largest = largestFile(out);
      if (largest) measure.largest = largest;
    }
    return measure;
  });
}

function generateLine(measure: GenerateMeasure): MeasureLine {
  return {
    key: measure.specId,
    n: 1,
    value: Number(measure.wallS.toFixed(1)),
    detail: `${measure.wallS.toFixed(1)} s, peak RSS ${measure.rssMb ?? "unmeasured"} MB, exit ${measure.exit}${measure.largest ? `, largest file ${measure.largest.file} ${measure.largest.lines} lines` : ""}${measure.why ? `; ${measure.why}` : ""}`,
  };
}

/** A generate number that only counts when the run exited 0 (a crash or out-of-memory exit is not met). */
function generateNumber(measure: GenerateMeasure, pick: (measure: GenerateMeasure) => number | undefined, notes: string[]): number {
  if (measure.exit !== 0) {
    notes.push(`generate ${measure.specId} did not finish clean (${measure.why}): not met`);
    return Number.NaN;
  }
  const value = pick(measure);
  if (value === undefined) {
    notes.push(`the number was not measured on ${measure.specId} (/usr/bin/time is needed for peak RSS): not met`);
    return Number.NaN;
  }
  return value;
}

/** G6-06: GitHub generate with the default (fast) gates, wall seconds or peak RSS in MB. */
export function githubGenerate(metric: "wall" | "rss") {
  return async (ctx: Pr6Context): Promise<OrgMeasure> => {
    const measure = await measureGenerate(ctx, "github");
    const notes: string[] = [];
    const value = generateNumber(measure, (entry) => (metric === "wall" ? Number(entry.wallS.toFixed(2)) : entry.rssMb), notes);
    return count(value, [generateLine(measure)], notes);
  };
}

/** G6-09: Stripe and Cloudflare generation, one number per row. */
export function sizeRow(specId: "stripe" | "cloudflare", metric: "wall" | "rss") {
  return async (ctx: Pr6Context): Promise<OrgMeasure> => {
    const measure = await measureGenerate(ctx, specId);
    const notes: string[] = [];
    const value = generateNumber(measure, (entry) => (metric === "wall" ? Number(entry.wallS.toFixed(2)) : entry.rssMb), notes);
    return count(value, [generateLine(measure)], notes);
  };
}

/** G6-09: the longest emitted source file over the GitHub, Stripe and Cloudflare kits. */
export async function largestEmittedFile(ctx: Pr6Context): Promise<OrgMeasure> {
  const lines: MeasureLine[] = [];
  const notes: string[] = [];
  let longest = 0;
  for (const specId of ["github", "stripe", "cloudflare"]) {
    const measure = await measureGenerate(ctx, specId);
    lines.push(generateLine(measure));
    if (measure.exit !== 0 || !measure.largest) {
      notes.push(`${specId} wrote no complete kit: not met`);
      longest = Number.NaN;
      continue;
    }
    longest = Math.max(longest, measure.largest.lines);
  }
  return count(longest, lines, notes);
}

// ------------------------------------------------------------------------------------------------
// G6-07: PR 1's perf budgets generate-petstore and generate-polar, head over anchor fa44b9b, as
// `bench perf` last recorded them for this commit (<cache>/last-perf.json, the file AR-02 reads).

interface RecordedPerf {
  budget: string;
  commit?: string;
  at?: string;
  headVsAnchor?: { ratio: number; low: number; high: number; within: boolean };
  note?: string;
}

export async function anchorRatio(ctx: Pr6Context): Promise<OrgMeasure> {
  const path = join(ctx.inputs.cacheDir, "last-perf.json");
  if (!existsSync(path)) throw new CannotScore(`not measured: no ${path}; run pnpm bench perf --budget generate-petstore --budget generate-polar --pr 6 first`);
  const recorded = JSON.parse(readFileSync(path, "utf8")) as RecordedPerf[];
  const head = ctx.head();
  const lines: MeasureLine[] = [];
  let worst = 0;
  for (const budget of ["generate-petstore", "generate-polar"]) {
    const entry = recorded.find((item) => item.budget === budget);
    if (!entry) throw new CannotScore(`not measured: ${path} has no ${budget} entry`);
    if (entry.commit !== head) throw new CannotScore(`not measured: the ${budget} entry is for ${entry.commit?.slice(0, 9) ?? "no commit"}, not this head ${head.slice(0, 9)}; run bench perf again`);
    if (!entry.headVsAnchor) throw new CannotScore(`not measured: ${budget} has no head over anchor ratio (${entry.note ?? "no note"})`);
    worst = Math.max(worst, entry.headVsAnchor.ratio);
    lines.push({ key: budget, n: 1, value: entry.headVsAnchor.ratio, detail: `95% ${entry.headVsAnchor.low} to ${entry.headVsAnchor.high}; ${entry.note ?? ""}` });
  }
  return count(worst, lines, ["the file set of decision D7 holds only once bench/perf/budget.ts reads the budgets' anchorComparison commands (C0 core change request); until then the ratio is of the plain command on both sides"]);
}

// ------------------------------------------------------------------------------------------------
// G6-10: CPU seconds of a cold import (no bytecode written or read), median of five runs.

const IMPORT_RUNS = 5;

/** The runtime requirements the kit's pyproject.toml declares. */
function declaredRequirements(kitDir: string): string[] {
  const toml = existsSync(join(kitDir, "pyproject.toml")) ? readFileSync(join(kitDir, "pyproject.toml"), "utf8") : "";
  const declared = /^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(toml)?.[1] ?? "";
  return [...declared.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
}

async function importCpu(ctx: Pr6Context, specId: string, module: (pkgDir: string) => string): Promise<{ seconds: number[]; module: string; why?: string }> {
  const kit = await ctx.goodKit(specId);
  const pkg = pythonPackageDir(kit.dir);
  if (!pkg) throw new CannotScore(`the ${specId} kit has no Python package`);
  // A private copy: the cached kit is never written to.
  const dir = ctx.scratch(`import-${specId}`);
  cpSync(pkg, join(dir, "src", basename(pkg)), { recursive: true, filter: (path) => !path.includes("__pycache__") });
  const name = module(join(dir, "src", basename(pkg)));
  const program = `import sys, time\nstart = time.process_time()\nimport ${name}\nsys.stdout.write("BENCH-IMPORT %.6f\\n" % (time.process_time() - start))\n`;
  const args = ["run", "--no-project", "--python", "3.12", ...declaredRequirements(kit.dir).flatMap((requirement) => ["--with", requirement]), "python", "-B", "-c", program];
  const env = { ...ctx.childEnv(dir), PYTHONPATH: join(dir, "src"), PYTHONDONTWRITEBYTECODE: "1" };
  const seconds: number[] = [];
  // One untimed run resolves the uv environment; the timed runs read no bytecode (-B, none written).
  for (let run = 0; run <= IMPORT_RUNS; run += 1) {
    const result = await runProcess("uv", args, { cwd: dir, env, timeoutMs: 600_000 });
    const value = Number(/BENCH-IMPORT ([\d.]+)/.exec(result.stdout)?.[1]);
    if (result.exit !== 0 || !Number.isFinite(value)) return { seconds: [], module: name, why: `import ${name} failed (exit ${result.exit}): ${lastLines(result.stderr || result.stdout)}` };
    if (run > 0) seconds.push(value);
  }
  return { seconds, module: name };
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** The longest .py module of a package, as a dotted import name. */
function largestModule(pkgDir: string): string {
  let best = { path: "__init__.py", lines: -1 };
  for (const path of listFiles(pkgDir)) {
    if (!path.endsWith(".py")) continue;
    const lines = readFileSync(join(pkgDir, path), "utf8").split("\n").length;
    if (lines > best.lines) best = { path, lines };
  }
  const parts = [basename(pkgDir), ...best.path.replace(/\.py$/, "").split("/")];
  if (parts.at(-1) === "__init__") parts.pop();
  return parts.join(".");
}

export function pythonImport(which: "package" | "largest-module") {
  return async (ctx: Pr6Context): Promise<OrgMeasure> => {
    const specId = which === "package" ? "openai" : "cloudflare";
    const measured = await importCpu(ctx, specId, which === "package" ? (pkg) => basename(pkg) : largestModule);
    if (measured.why) return count(Number.NaN, [{ key: `${specId} ${measured.module}`, n: 0, detail: measured.why }], ["the import did not finish: not met"]);
    const value = Number(median(measured.seconds).toFixed(3));
    return count(value, [{ key: `${specId} ${measured.module}`, n: measured.seconds.length, value, detail: `CPU s per run: ${measured.seconds.map((entry) => entry.toFixed(3)).join(", ")}` }], [`process_time() around the import, median of ${IMPORT_RUNS} runs with no bytecode, uv with the kit's declared requirements on Python 3.12`]);
  };
}

