// `bench truth`: precision and recall per tool on every labeled data set, from the recorded
// regrade outputs (default) or a live run of the build under test where the input is on disk.
//   --dataset id   one data set (repeatable)      --live    run the build under test
//   --export       write src/data/precision.json   --json    print the scores as JSON
//   --lock         rewrite bench/data/labels/labels.lock.json (adding a new label file)
//   --verify       only check the files against labels.lock.json
import { join } from "node:path";
import type { BenchEnv } from "../core/types.js";
import { exportPrecision, precisionJson, writePrecision } from "./export.js";
import { labelsDir, verifyLock, writeLock } from "./lock.js";
import { DATASETS } from "./datasets.js";
import { LabelsLockError, runTruth, type TruthRun } from "./run.js";
import type { ToolScore } from "./types.js";

export const TRUTH_USAGE = `  truth [--dataset id]... [--live] [--export] [--json] [--lock] [--verify]
                                     precision and recall per tool on the labeled data sets`;

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;

export function formatTruth(run: TruthRun): string {
  const lines = [`bench truth: corpus ${run.corpusHash.slice(0, 12)}, labels as of ${run.date}`, ""];
  const header = ["data set", "tool", "mode", "ran", "recall", "precision (defect)", "judged d/t/f", "unjudged"];
  const rows = run.scores.map((score) => [
    score.dataset,
    score.tool,
    `${score.mode}/${score.basis}`,
    `${score.ran}/${score.cases}`,
    score.expected ? `${score.found}/${score.expected} ${pct(score.recall)}` : "-",
    score.judgedShown ? `${score.defect}/${score.judgedShown} ${pct(score.precisionDefect.point)} [${pct(score.precisionDefect.lower)}, ${pct(score.precisionDefect.upper)}]` : "-",
    score.judgedShown ? `${score.defect}/${score.trueNotDefect}/${score.false}` : "-",
    String(score.unjudged),
  ]);
  const widths = header.map((cell, index) => Math.max(cell.length, ...rows.map((row) => row[index]!.length)));
  const line = (cells: string[]): string => cells.map((cell, index) => cell.padEnd(widths[index]!)).join("  ").trimEnd();
  lines.push(line(header), line(widths.map((width) => "-".repeat(width))), ...rows.map(line));
  const notes = run.scores.flatMap((score) => score.notes.map((note) => `  ${score.dataset} (${score.tool}): ${note}`));
  if (notes.length) lines.push("", "Notes:", ...notes);
  const purposes = DATASETS.filter((dataset) => dataset.purpose).map((dataset) => `  ${dataset.id}: ${dataset.purpose}`);
  if (purposes.length) lines.push("", "Label sets that score no tool:", ...purposes);
  if (run.absent.length) lines.push("", "Planned label sets not committed:", ...run.absent.map((row) => `  ${row.dataset}: ${row.reason}`));
  return `${lines.join("\n")}\n`;
}

/** The ledger form of a score: small, no evidence arrays. */
export function toolScoreLike(score: ToolScore): { tool: string; dataset: string; [key: string]: unknown } {
  return {
    tool: score.tool,
    dataset: score.dataset,
    mode: score.mode,
    ran: score.ran,
    cases: score.cases,
    found: score.found,
    expected: score.expected,
    recall: score.recall,
    recallInterval: score.recallInterval,
    judgedShown: score.judgedShown,
    defect: score.defect,
    trueNotDefect: score.trueNotDefect,
    false: score.false,
    precisionDefect: score.precisionDefect,
    unjudged: score.unjudged,
  };
}

export interface TruthArgs {
  datasets: string[];
  live: boolean;
  export: boolean;
  json: boolean;
  lock: boolean;
  verify: boolean;
}

export async function truthCommand(args: TruthArgs, env: BenchEnv, out: (text: string) => void, err: (text: string) => void): Promise<number> {
  const dir = labelsDir(env.repoRoot);
  if (args.lock) {
    const lock = writeLock(dir);
    out(`wrote ${join(dir, "labels.lock.json")}: ${Object.keys(lock.files).length} files, corpus ${lock.corpusHash}\n`);
    return 0;
  }
  if (args.verify) {
    const check = verifyLock(dir);
    if (check.ok) {
      out(`bench truth: labels match labels.lock.json (corpus ${check.corpusHash})\n`);
      return 0;
    }
    err(`${new LabelsLockError(check).message}\n`);
    return 1;
  }
  let run: TruthRun;
  try {
    run = await runTruth(args.datasets.length ? args.datasets : "all", env, args.live ? "live" : "recorded");
  } catch (error) {
    if (error instanceof LabelsLockError) {
      err(`${error.message}\n`);
      return 1;
    }
    throw error;
  }
  out(args.json ? `${JSON.stringify(run, null, 2)}\n` : formatTruth(run));
  if (args.export) {
    if (args.datasets.length) {
      err("--export writes the table from every data set; drop --dataset\n");
      return 2;
    }
    const table = exportPrecision(run.scores, run.corpusHash, run.date);
    const path = join(env.repoRoot, "src", "data", "precision.json");
    writePrecision(path, table);
    err(`wrote ${path}: ${table.cells.length} cells (${precisionJson(table).length} bytes)\n`);
  }
  return 0;
}
