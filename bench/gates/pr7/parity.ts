// Gate rows that read `lockstep parity <kit> --jobs 4 --json` (design-pr7.md 4.11, 5.12, 9.3): G7-06
// the cells that differ and the excluded share, G7-08 the CLI example cells, G7-22 the GitHub wall
// clock. One run per kit per check, shared by the four rows.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listFiles } from "../../core/paths.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { absentCommand, count, lastLines } from "../pr6/context.js";
import { failedKitLine, type KitHandle, type Pr7Context } from "./context.js";
import { routeOf } from "./kit.js";

export interface ParityCellView {
  example: string;
  operation: string;
  surface: string;
  status: string;
  detail?: string;
}
export interface ParityReportView {
  schema: string;
  cells: ParityCellView[];
  excluded?: Array<{ example: string; surface: string; reason: string }>;
  wallMs?: number;
}
export interface ParityRun {
  kit: KitHandle;
  report?: ParityReportView;
  wallS: number;
  why?: string;
}

export const PARITY_JOBS = 4;

/** `lockstep parity <kit> --jobs 4 --json`, once per kit per check. Exit 2 (a missing toolchain) is cannot-run. */
export function parityRun(ctx: Pr7Context, specId: string): Promise<ParityRun> {
  return ctx.once(`parity:${specId}`, async () => {
    const kit = await ctx.kit(specId);
    if (!kit.ok) return { kit, wallS: Number.NaN, why: kit.why };
    const dir = ctx.scratch(`parity-${specId}`);
    ctx.log(`lockstep parity ${specId} --jobs ${PARITY_JOBS}`);
    const result = await ctx.tool().run("parity", [kit.dir, "--jobs", String(PARITY_JOBS), "--json"], { cwd: dir, env: ctx.childEnv(dir), timeoutMs: 3_600_000 });
    absentCommand(result, "parity");
    const wallS = result.ms / 1000;
    if (result.exit === 2) throw new CannotScore(`lockstep parity ${specId} cannot run (exit 2): ${lastLines(result.stderr || result.stdout)}`);
    let report: ParityReportView;
    try {
      report = result.json() as ParityReportView;
    } catch {
      return { kit, wallS, why: `lockstep parity ${specId} printed no JSON (exit ${result.timedOut ? "timeout" : result.exit}): ${lastLines(result.stderr)}` };
    }
    if (report.schema !== "lockstep.parity/1" || !Array.isArray(report.cells)) return { kit, wallS, why: `lockstep parity ${specId}: not a lockstep.parity/1 report (exit ${result.exit})` };
    return { kit, report, wallS };
  });
}

// ------------------------------------------------------------------------------------------------
// The allowed exclusion reasons (bench/data/gates/pr7-parity-exclusions.json).

interface ExclusionReason {
  id: string;
  check: "ledger" | "text";
  text?: string;
  surfaces: string[];
}
interface ExclusionFile {
  schema: "bench.parity-exclusions/v1";
  reasons: ExclusionReason[];
  neverExcluded: string[];
}

export function readExclusions(root: string): ExclusionFile {
  const path = join(root, "bench", "data", "gates", "pr7-parity-exclusions.json");
  const file = JSON.parse(readFileSync(path, "utf8")) as ExclusionFile;
  if (file.schema !== "bench.parity-exclusions/v1") throw new Error(`${path}: not a bench.parity-exclusions/v1 file`);
  return file;
}

/** Ledger rows a kit ships, when it ships any: (route, target) pairs marked omitted. */
export function ledgerOmissions(kitDir: string): Set<string> | undefined {
  const rows: Array<{ subject?: string; target?: string; status?: string; construct?: string }> = [];
  const take = (value: unknown): void => {
    if (Array.isArray(value)) rows.push(...(value as typeof rows));
  };
  for (const rel of ["ledger.json", ".lockstep/ledger.json"]) {
    const path = join(kitDir, rel);
    if (existsSync(path)) {
      const json = JSON.parse(readFileSync(path, "utf8")) as unknown;
      take(Array.isArray(json) ? json : (json as { rows?: unknown; ledger?: unknown }).rows ?? (json as { ledger?: unknown }).ledger);
    }
  }
  for (const rel of ["surface-contract.json", "surface-manifest.v2.json"]) {
    const path = join(kitDir, rel);
    if (existsSync(path)) take((JSON.parse(readFileSync(path, "utf8")) as { ledger?: unknown }).ledger);
  }
  if (!rows.length) return undefined;
  return new Set(rows.filter((row) => row.status === "omitted" && row.subject && row.target).map((row) => `${routeOf(row.subject!)}\0${row.target}`));
}

const TARGET_OF: Record<string, string> = { "python-async": "python" };

/** Why an excluded cell is not allowed, or undefined when one of the reasons allows it (textOnly when the ledger could not be read). */
export function exclusionProblem(cell: ParityCellView, reason: string, file: ExclusionFile, omitted: Set<string> | undefined): { problem?: string; textOnly?: boolean } {
  if (!reason.trim()) return { problem: "no reason" };
  const lower = reason.toLowerCase();
  if (file.neverExcluded.some((word) => lower.includes(word.toLowerCase()))) return { problem: `a missing toolchain is cannot-run, never excluded: ${reason}` };
  for (const allowed of file.reasons) {
    if (!allowed.surfaces.includes(cell.surface)) continue;
    if (allowed.check === "text" && allowed.text && lower.includes(allowed.text.toLowerCase())) return {};
    if (allowed.check === "ledger") {
      if (omitted) {
        if (omitted.has(`${routeOf(cell.operation)}\0${TARGET_OF[cell.surface] ?? cell.surface}`)) return {};
      } else if (/\bledger\b|\bomit/i.test(reason)) return { textOnly: true };
    }
  }
  return { problem: `reason not allowed: ${reason}` };
}

interface CellCounts {
  cells: number;
  bad: number;
  excluded: number;
  textOnly: number;
  cliBad: number;
  cliCells: number;
  byStatus: Map<string, number>;
  examples: string[];
}

/** The cell counts of one parity report against the exclusion file. */
export function countCells(report: ParityReportView, kitDir: string, file: ExclusionFile): CellCounts {
  const omitted = ledgerOmissions(kitDir);
  const reasons = new Map((report.excluded ?? []).map((entry) => [`${entry.example}\0${entry.surface}`, entry.reason]));
  const out: CellCounts = { cells: report.cells.length, bad: 0, excluded: 0, textOnly: 0, cliBad: 0, cliCells: 0, byStatus: new Map(), examples: [] };
  for (const cell of report.cells) {
    out.byStatus.set(cell.status, (out.byStatus.get(cell.status) ?? 0) + 1);
    if (cell.surface === "cli") out.cliCells += 1;
    let bad = false;
    if (cell.status === "excluded") {
      out.excluded += 1;
      const judged = exclusionProblem(cell, reasons.get(`${cell.example}\0${cell.surface}`) ?? cell.detail ?? "", file, omitted);
      if (judged.textOnly) out.textOnly += 1;
      if (judged.problem) {
        bad = true;
        if (out.examples.length < 3) out.examples.push(`${cell.example} ${cell.surface}: ${judged.problem}`);
      }
    } else if (cell.status !== "match") {
      bad = true;
      if (out.examples.length < 3) out.examples.push(`${cell.example} ${cell.surface}: ${cell.status}${cell.detail ? ` (${cell.detail.slice(0, 80)})` : ""}`);
    }
    if (bad) {
      out.bad += 1;
      if (cell.surface === "cli") out.cliBad += 1;
    }
  }
  return out;
}

async function perKit(ctx: Pr7Context, pick: (counts: CellCounts, run: ParityRun) => { value: number; line: MeasureLine }, combine: "sum" | "max"): Promise<OrgMeasure> {
  const file = readExclusions(ctx.inputs.repoRoot);
  const lines: MeasureLine[] = [];
  const notes = ctx.subsetNotes();
  let value = 0;
  for (const specId of ctx.gateKits()) {
    const run = await parityRun(ctx, specId);
    if (!run.kit.ok) {
      lines.push(failedKitLine(run.kit));
      value = Number.NaN;
      continue;
    }
    if (!run.report) {
      lines.push({ key: specId, n: 0, detail: `${run.why}: not met` });
      value = Number.NaN;
      continue;
    }
    const counts = countCells(run.report, run.kit.dir, file);
    if (counts.textOnly) notes.push(`${specId}: ${counts.textOnly} excluded cells accepted by their reason text only (the kit ships no ledger file)`);
    const picked = pick(counts, run);
    lines.push(picked.line);
    value = combine === "sum" ? value + picked.value : Math.max(value, picked.value);
  }
  return count(value, lines, notes);
}

const statusText = (counts: CellCounts): string => [...counts.byStatus].map(([status, n]) => `${status} ${n}`).join(", ");

/** G7-06.cells: cells neither match nor allowed excluded. */
export const parityCells = (ctx: Pr7Context): Promise<OrgMeasure> =>
  perKit(ctx, (counts, run) => ({ value: counts.bad, line: { key: run.kit.specId, n: counts.cells, value: counts.bad, detail: `${statusText(counts)}${counts.examples.length ? `; ${counts.examples.join("; ")}` : ""}` } }), "sum");

/** G7-06.excluded: the largest excluded share. */
export const parityExcluded = (ctx: Pr7Context): Promise<OrgMeasure> =>
  perKit(ctx, (counts, run) => {
    const share = counts.cells ? counts.excluded / counts.cells : Number.NaN;
    return { value: share, line: { key: run.kit.specId, n: counts.cells, successes: counts.excluded, detail: `${counts.excluded} of ${counts.cells} cells excluded` } };
  }, "max");

/** G7-08: CLI cells neither match nor allowed excluded. */
export const cliExamples = (ctx: Pr7Context): Promise<OrgMeasure> =>
  perKit(ctx, (counts, run) => ({ value: counts.cliBad, line: { key: run.kit.specId, n: counts.cliCells, value: counts.cliBad, detail: `${counts.cliBad} of ${counts.cliCells} CLI cells fail` } }), "sum");

/** G7-22: wall seconds of the GitHub run with 4 jobs. */
export async function parityWall(ctx: Pr7Context): Promise<OrgMeasure> {
  const run = await parityRun(ctx, ctx.oneKit("github"));
  if (!run.kit.ok) return count(Number.NaN, [failedKitLine(run.kit)], ["the github kit did not generate: not met"]);
  if (!run.report) return count(Number.NaN, [{ key: "github", n: 0, detail: `${run.why}` }], ["the parity run did not finish: not met"]);
  const examples = listFiles(join(run.kit.dir, "examples")).length;
  return count(Number(run.wallS.toFixed(1)), [{ key: "github", n: run.report.cells.length, value: Number(run.wallS.toFixed(1)), detail: `${run.report.cells.length} cells, ${examples} example files, --jobs ${PARITY_JOBS}${run.report.wallMs !== undefined ? `, report wallMs ${run.report.wallMs}` : ""}` }], ["wall clock of the whole command as bench timed it"]);
}
