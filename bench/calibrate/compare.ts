// Calibration (design 4.6, PLAN section 3): the bench's verdicts against the 15 regrade reports, cell
// by cell. A cell is one rubric row on one regrade column (a kit, or the report's worst-of column).
// Only cells the regrade gave to a Lockstep kit are compared (kind "lockstep"; "old" cells graded an
// earlier build, "exemplar" cells a rival). A cell is compared when the bench ran the row's criterion
// on a kit the column names and got pass, partial, fail or not-applicable; a bench "unknown" is a
// measurement the bench could not make and is counted apart, never as agreement.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataPath } from "../core/paths.js";
import type { RunResult } from "../core/runner.js";
import { rowVerdict } from "../core/scorecard.js";
import { AREAS, type Area, type CriterionId, type Verdict, type VerdictStatus } from "../core/types.js";

export type RegradeStatus = "pass" | "partial" | "fail" | "na";
export interface CalibrationCell {
  row: CriterionId;
  subject: string;
  kind: "lockstep" | "old" | "exemplar" | "verification";
  regrade: RegradeStatus;
  source: string;
}
interface CalibrationFile {
  schema: "bench.calibration/v1";
  area: Area;
  report: string;
  cells: CalibrationCell[];
}

export interface Disagreement {
  row: CriterionId;
  subject: string;
  kits: string[];
  regrade: RegradeStatus;
  bench: VerdictStatus;
  source: string;
  /** The settlement ruling when one exists. */
  settled?: string;
}
export interface CalibrationResult {
  area: Area;
  /** Every cell of the area's calibration file. */
  cells: number;
  /** Lockstep cells whose column names a kit this run judged, with a bench verdict that is not unknown. */
  compared: number;
  agree: number;
  /** agree / compared; NaN when nothing was compared. */
  agreement: number;
  disagreements: Disagreement[];
  /** Lockstep cells not compared: the column's kits were not in the run, or the row has no criterion. */
  notCompared: number;
  /** Lockstep cells where the bench ran and said unknown. */
  benchUnknown: number;
  /**
   * Worst-of cells where only some of the column's kits ran: compared for information, never counted
   * in agreement (a worst over fewer kits is a different measurement).
   */
  subset: { compared: number; agree: number; disagreements: Disagreement[] };
  perRow: Array<{ row: CriterionId; compared: number; agree: number }>;
}

/**
 * Which bench kits a regrade column stands for. A single kit, or the worst-of column (the report's
 * "New" / "Now" summary over the kits it graded). Columns for kits bench does not build (Adyen,
 * Anthropic, Sentry, Steel) map to nothing and are not compared.
 */
const COLUMN_KITS: Record<string, string[]> = {
  Harbor: ["harbor"],
  H: ["harbor"],
  "New H": ["harbor"],
  "Lockstep H": ["harbor"],
  "Harbor new": ["harbor"],
  Resend: ["resend"],
  Rs: ["resend"],
  "Lockstep Resend": ["resend"],
  GitHub: ["github"],
  G: ["github"],
  "New G": ["github"],
  "Lockstep G": ["github"],
  "GitHub new": ["github"],
  O: ["openai"],
  "Lockstep OpenAI": ["openai"],
  "Hetzner new": ["hetzner-cloud"],
};
/** The worst-of columns and the kits each report graded under them. */
const WORST_OF: Record<string, Record<string, string[]>> = {
  "ts-sdk": { New: ["harbor", "resend", "github"] },
  "py-sdk": { New: ["harbor", "resend", "openai"] },
  cli: { New: ["harbor", "adyen-checkout", "github"] },
  mcp: { Now: ["harbor", "adyen-checkout", "hetzner-cloud", "sentry", "github"], "Lockstep now": ["harbor", "adyen-checkout", "hetzner-cloud", "sentry", "github"] },
  docs: {
    "Lockstep new: Harbor / Hetzner / GitHub": ["harbor", "hetzner-cloud", "github"],
    "Lockstep new: Harbor / Hetzner / GitHub #1": ["harbor", "hetzner-cloud", "github"],
    "Lockstep new: Harbor / Hetzner / GitHub #2": ["harbor", "hetzner-cloud", "github"],
    "Lockstep new: Harbor / Hetzner / GitHub #3": ["harbor", "hetzner-cloud", "github"],
  },
};

export function columnKits(area: Area, column: string): string[] {
  return WORST_OF[area]?.[column] ?? COLUMN_KITS[column] ?? [];
}

export function loadCalibration(area: Area, date = "2026-11-17", root?: string): CalibrationFile | undefined {
  const path = dataPath(`calibration/${date}/${area}.json`, root);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as CalibrationFile) : undefined;
}

export function calibrationDates(root?: string): string[] {
  const dir = dataPath("calibration", root);
  return existsSync(dir) ? readdirSync(dir).filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name)).sort() : [];
}

const agrees = (regrade: RegradeStatus, bench: VerdictStatus): boolean => (regrade === "na" ? bench === "not-applicable" : regrade === bench);

/**
 * Compare one run with the calibration cells. `settled` gives the ruling for a disagreement
 * (settle.ts). A verifier's own call on a row ("My call") replaces the report's worst-of value for
 * that row, because the verification pass corrected it.
 */
/** How the runner opens the note of a verdict on a kit whose generate failed (bench/core/runner.ts). */
export const FAILED_KIT_NOTE = "the build shipped no kit for this spec";

export function compareRun(run: Pick<RunResult, "verdicts" | "subjects">, areas: readonly Area[], settled: (d: Disagreement) => string | undefined = () => undefined, root?: string): CalibrationResult[] {
  // A kit whose generate failed was not judged as a kit (every criterion failed on it unrun), while
  // the regrade judged a kit an older build did produce: comparing the two says nothing about a criterion.
  const failedKits = new Set(run.subjects.filter((subject) => run.verdicts.some((verdict) => verdict.subject === subject.id) && run.verdicts.filter((verdict) => verdict.subject === subject.id).every((verdict) => verdict.note.startsWith(FAILED_KIT_NOTE))).map((subject) => subject.id));
  const kitOf = new Map(run.subjects.filter((subject) => subject.kind === "kit" && subject.specId && !failedKits.has(subject.id)).map((subject) => [subject.id, subject.specId!]));
  const results: CalibrationResult[] = [];
  for (const area of areas) {
    const file = loadCalibration(area, undefined, root);
    const cells = file?.cells ?? [];
    const corrected = new Map(cells.filter((cell) => cell.kind === "verification" && cell.subject === "My call").map((cell) => [cell.row, cell.regrade]));
    const result: CalibrationResult = { area, cells: cells.length, compared: 0, agree: 0, agreement: Number.NaN, disagreements: [], notCompared: 0, benchUnknown: 0, subset: { compared: 0, agree: 0, disagreements: [] }, perRow: [] };
    const ranKits = new Set(kitOf.values());
    const rows = new Map<CriterionId, { compared: number; agree: number }>();
    for (const cell of cells) {
      if (cell.kind !== "lockstep") continue;
      const kits = columnKits(area, cell.subject);
      const worst = Boolean(WORST_OF[area]?.[cell.subject]);
      const verdicts: Verdict[] = run.verdicts.filter((verdict) => verdict.criterion === cell.row && kits.includes(kitOf.get(verdict.subject) ?? ""));
      if (verdicts.length === 0) {
        result.notCompared += 1;
        continue;
      }
      const bench = rowVerdict(verdicts);
      if (bench === "unknown") {
        result.benchUnknown += 1;
        continue;
      }
      const regrade = worst && corrected.has(cell.row) ? corrected.get(cell.row)! : cell.regrade;
      if (worst && !kits.every((kit) => ranKits.has(kit))) {
        result.subset.compared += 1;
        if (agrees(regrade, bench)) result.subset.agree += 1;
        else result.subset.disagreements.push({ row: cell.row, subject: cell.subject, kits: [...new Set(verdicts.map((verdict) => kitOf.get(verdict.subject)!))], regrade, bench, source: cell.source });
        continue;
      }
      const row = rows.get(cell.row) ?? { compared: 0, agree: 0 };
      row.compared += 1;
      result.compared += 1;
      if (agrees(regrade, bench)) {
        row.agree += 1;
        result.agree += 1;
      } else {
        const ran = [...new Set(verdicts.map((verdict) => kitOf.get(verdict.subject)!))];
        const disagreement: Disagreement = { row: cell.row, subject: cell.subject, kits: ran, regrade, bench, source: cell.source };
        const ruling = settled(disagreement);
        result.disagreements.push(ruling ? { ...disagreement, settled: ruling } : disagreement);
      }
      rows.set(cell.row, row);
    }
    result.agreement = result.compared ? result.agree / result.compared : Number.NaN;
    result.perRow = [...rows].map(([row, counts]) => ({ row, ...counts })).sort((a, b) => a.row.localeCompare(b.row));
    results.push(result);
  }
  return results;
}

export function allAreas(): Area[] {
  return [...AREAS];
}

export function formatCalibration(results: readonly CalibrationResult[], bar = 0.85): string {
  const lines = [
    "bench calibrate: bench verdicts against the 15 regrade reports (Lockstep-kit cells only)",
    "A cell compares when the run judged every kit its column names; a worst-of column over only some of them is the subset column, not counted.",
    "",
    "area            cells compared agree agreement  unsettled  not compared  bench unknown  subset agree",
  ];
  let compared = 0;
  let agree = 0;
  for (const result of results) {
    compared += result.compared;
    agree += result.agree;
    const unsettled = result.disagreements.filter((entry) => !entry.settled).length;
    const share = result.compared ? `${(result.agreement * 100).toFixed(1)}%` : "n/a";
    const mark = !result.compared ? "  " : result.agreement >= bar ? "  " : "! ";
    lines.push(`${mark}${result.area.padEnd(14)} ${String(result.cells).padStart(5)} ${String(result.compared).padStart(8)} ${String(result.agree).padStart(5)} ${share.padStart(9)} ${String(unsettled).padStart(10)} ${String(result.notCompared).padStart(13)} ${String(result.benchUnknown).padStart(14)} ${`${result.subset.agree}/${result.subset.compared}`.padStart(13)}`);
  }
  lines.push("", `overall: ${agree} of ${compared} compared cells agree${compared ? ` (${((agree / compared) * 100).toFixed(1)}%)` : ""}; bar ${(bar * 100).toFixed(0)}% per area`);
  const open = results.flatMap((result) => result.disagreements.filter((entry) => !entry.settled));
  if (open.length) {
    lines.push("", `unsettled disagreements (${open.length}):`);
    for (const entry of open.slice(0, 80)) lines.push(`  ${entry.row.padEnd(22)} ${entry.subject.padEnd(10)} regrade ${entry.regrade.padEnd(7)} bench ${entry.bench.padEnd(14)} ${entry.source}`);
    if (open.length > 80) lines.push(`  ... ${open.length - 80} more (--json lists all)`);
  }
  return `${lines.join("\n")}\n`;
}

export function runFile(cacheDir: string, tier: string): string {
  return join(cacheDir, `last-run-${tier}.json`);
}
