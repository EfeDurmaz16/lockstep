// The reference line: what the best public SDK of a surface scores on the same rubric, through the
// same criteria and drivers. `bench exemplars --write` stores the last full control run in
// bench/data/exemplars/reference.json; a grade prints the best exemplar of its area next to the
// Lockstep grade. The rubric asks more than the best public SDKs deliver (founder decision,
// 2026-11-23), so the line says how far the best of them gets, never what Lockstep must reach.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dataPath } from "./paths.js";
import type { Grade } from "./policy.js";
import type { Area, SurfaceArea } from "./types.js";

export interface ExemplarReference {
  exemplar: string;
  /** The pinned registry version of the exemplar (exemplars.lock.json). */
  version: string;
  area: SurfaceArea;
  score: number;
  grade: Grade;
  rows: number;
  applicable: number;
  pass: number;
  partial: number;
  fail: number;
  unknown: number;
  /** Rows that are fail, partial or unknown. */
  belowPass: number;
  unruled: number;
  stale: number;
  open: number;
  instrumentGaps: number;
  instrumentGapShare: number;
  /** The exemplar control on this run: every below-pass row ruled, instrument gaps within the ceiling. */
  control: "pass" | "fail";
  reasons: string[];
  /** settlements and exemplarsLock: sha256 of the rulings and the exemplar pins the control was read with. */
  measured: { commit: string; dirty: boolean; at: string; tier: string; criteria: string; rubrics: string; settlements?: string; exemplarsLock?: string };
}

export interface ReferenceFile {
  schema: "bench.exemplar-reference/v1";
  instrumentGapCeiling: number;
  exemplars: ExemplarReference[];
}

export interface AreaReference {
  area: Area;
  /** The best-scoring exemplar of the area. */
  best: Pick<ExemplarReference, "exemplar" | "version" | "score" | "grade" | "control" | "applicable" | "instrumentGaps" | "open" | "stale" | "unruled">;
  others: Array<Pick<ExemplarReference, "exemplar" | "version" | "score" | "grade" | "control">>;
  measuredAt: string;
  /** False when the criteria, the rubrics, the rulings or the exemplar pins changed since the reference was measured. */
  current: boolean;
  line: string;
}

export const REFERENCE_PATH = "exemplars/reference.json";

const sha256Of = (path: string): string => (existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : "none");

/** The hashes of the files a control result also depends on: the rulings and the exemplar pins. */
export function controlInputHashes(root?: string): { settlements: string; exemplarsLock: string } {
  return { settlements: sha256Of(dataPath("calibration/settlements.json", root)), exemplarsLock: sha256Of(dataPath("exemplars/exemplars.lock.json", root)) };
}

export function loadReference(root?: string): ReferenceFile | undefined {
  const path = dataPath(REFERENCE_PATH, root);
  if (!existsSync(path)) return undefined;
  const file = JSON.parse(readFileSync(path, "utf8")) as ReferenceFile;
  if (file.schema !== "bench.exemplar-reference/v1") throw new Error(`${path}: schema is not bench.exemplar-reference/v1`);
  return file;
}

const percent = (score: number): string => `${(score * 100).toFixed(1)}%`;

/**
 * The reference of one area: its best-scoring exemplar, the others behind it. Undefined when no
 * exemplar of the area has a stored run (the nine system areas have no exemplar).
 */
export function referenceForArea(area: Area, file: ReferenceFile | undefined, hashes?: { criteria: string; rubrics: string; settlements?: string; exemplarsLock?: string }): AreaReference | undefined {
  const entries = (file?.exemplars ?? []).filter((entry) => entry.area === area).sort((a, b) => b.score - a.score || a.exemplar.localeCompare(b.exemplar));
  const best = entries[0];
  if (!best) return undefined;
  // A ruling or a pin that changed can turn the control from pass to fail, so they count like the criteria.
  const same = (entry: ExemplarReference) =>
    entry.measured.criteria === hashes!.criteria &&
    entry.measured.rubrics === hashes!.rubrics &&
    (hashes!.settlements === undefined || entry.measured.settlements === hashes!.settlements) &&
    (hashes!.exemplarsLock === undefined || entry.measured.exemplarsLock === hashes!.exemplarsLock);
  const current = hashes === undefined || entries.every(same);
  const control =
    best.control === "pass" && !current
      ? "the control passed on it when measured, so read the score as provisional"
      : best.control === "pass"
      ? "the control passes on it"
      : `the control does not pass on it yet (${[best.open ? `${best.open} open` : "", best.stale ? `${best.stale} stale` : "", best.unruled ? `${best.unruled} unruled` : "", `${best.instrumentGaps} instrument gaps of ${best.applicable} applicable rows`].filter(Boolean).join(", ")}), so read the score as provisional`;
  const others = entries.slice(1).map((entry) => `${entry.exemplar} ${percent(entry.score)}`);
  const line = `best public SDK scores ${percent(best.score)} on this rubric (${best.exemplar} ${best.version}, grade ${best.grade}); ${control}${others.length ? `; also ${others.join(", ")}` : ""}${current ? "" : "; measured before the last change of the criteria, rubrics, rulings or exemplar pins, rerun bench exemplars --write"}`;
  return {
    area,
    best: { exemplar: best.exemplar, version: best.version, score: best.score, grade: best.grade, control: best.control, applicable: best.applicable, instrumentGaps: best.instrumentGaps, open: best.open, stale: best.stale, unruled: best.unruled },
    others: entries.slice(1).map((entry) => ({ exemplar: entry.exemplar, version: entry.version, score: entry.score, grade: entry.grade, control: entry.control })),
    measuredAt: best.measured.commit,
    current,
    line,
  };
}

export function referencesFor(areas: readonly Area[], root: string | undefined, hashes?: { criteria: string; rubrics: string }): AreaReference[] {
  const file = loadReference(root);
  const all = hashes ? { ...hashes, ...controlInputHashes(root) } : undefined;
  return areas.map((area) => referenceForArea(area, file, all)).filter((reference): reference is AreaReference => reference !== undefined);
}
