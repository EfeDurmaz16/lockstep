// runTruth: read every data set through a verified labels.lock.json, turn each into the scored
// sets it holds (one per tool), get the outputs (recorded from the regrade evidence, or live from
// the build under test where the input is on disk), and score them.
import type { BenchEnv } from "../core/types.js";
import { DATASETS, newestLabeledAt, type Dataset } from "./datasets.js";
import { labelsDir, verifyLock, type LockCheck } from "./lock.js";
import { scoreTool } from "./score.js";
import type { ToolScore } from "./types.js";

export class LabelsLockError extends Error {
  constructor(readonly check: LockCheck) {
    super(
      `bench/data/labels does not match labels.lock.json (${[
        check.changed.length ? `changed: ${check.changed.slice(0, 5).join(", ")}` : "",
        check.added.length ? `not in the lock: ${check.added.slice(0, 5).join(", ")}` : "",
        check.removed.length ? `missing: ${check.removed.slice(0, 5).join(", ")}` : "",
      ]
        .filter(Boolean)
        .join("; ")}); wire truth is frozen, surface truth moves only by the relabel procedure`,
    );
  }
}

export interface TruthRun {
  corpusHash: string;
  date: string;
  scores: ToolScore[];
  /** Data sets named in design 7.6 that are not committed, with the reason. */
  absent: Array<{ dataset: string; reason: string }>;
}

export function datasetsFor(ids: readonly string[] | "all"): Dataset[] {
  if (ids === "all") return DATASETS;
  const unknown = ids.filter((id) => !DATASETS.some((dataset) => dataset.id === id));
  if (unknown.length) throw new Error(`unknown truth data set ${unknown.join(", ")} (known: ${DATASETS.map((dataset) => dataset.id).join(", ")})`);
  return DATASETS.filter((dataset) => ids.includes(dataset.id));
}

export async function runTruth(ids: readonly string[] | "all", env: BenchEnv, mode: "recorded" | "live"): Promise<TruthRun> {
  const dir = labelsDir(env.repoRoot);
  const check = verifyLock(dir);
  if (!check.ok) throw new LabelsLockError(check);
  const scores: ToolScore[] = [];
  const chosen = datasetsFor(ids);
  for (const dataset of chosen) {
    const sets = dataset.sets(dir);
    for (const set of sets) {
      const outputs = mode === "live" && set.live ? await set.live(env) : set.recorded();
      const score = scoreTool(set.file, outputs, mode === "live" && set.live ? "live" : "recorded");
      if (mode === "live" && !set.live) score.notes.unshift("no live input on disk: scored from the recorded outputs");
      if (set.inPrecision === false) {
        score.inPrecision = false;
        score.notes.push("re-scores labels another set exports: left out of precision.json");
      }
      scores.push(score);
    }
  }
  return { corpusHash: check.corpusHash, date: newestLabeledAt(dir, chosen), scores, absent: ABSENT };
}

/** Planned data sets (design-pr1.md 7.6) that B3 did not commit, and why. */
export const ABSENT: Array<{ dataset: string; reason: string }> = [];
