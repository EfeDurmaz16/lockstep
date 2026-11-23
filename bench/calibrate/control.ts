// The exemplar control rule (founder decision, 2026-11-23). The rubric asks more than the best
// public SDKs deliver, and it stays that strict, so an exemplar is not required to score A. The
// control proves something else: that the instrument reads a real SDK correctly. It passes for an
// exemplar when every row below pass (fail, partial or unknown) has a current written ruling (none
// unruled, none stale, none open) and the rows ruled "instrument-gap" (bench could not read that
// SDK) are at most INSTRUMENT_GAP_CEILING of the exemplar's applicable rows. The exemplar's score is
// kept as the reference line of its area (core/reference.ts).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { exemplarEntry } from "../core/exemplars.js";
import { dataPath } from "../core/paths.js";
import { loadReference, REFERENCE_PATH, type ExemplarReference, type ReferenceFile } from "../core/reference.js";
import type { VerdictStatus } from "../core/types.js";
import type { ExemplarRuling } from "./settle.js";

/** The most rows of one exemplar that may be ruled "instrument-gap", as a share of its applicable rows. */
export const INSTRUMENT_GAP_CEILING = 0.1;

/** What the rule reads from one exemplar run. */
export interface ControlInput {
  exemplar: string;
  area: string;
  loaded: boolean;
  note: string;
  verdicts: ReadonlyArray<{ criterion: string; status: VerdictStatus; settled?: string; open?: string; stale?: string; ruling?: ExemplarRuling | "open" }>;
  score?: { applicable: number; perRow: Record<string, VerdictStatus> };
}

export interface ExemplarControl {
  ok: boolean;
  /** Rubric rows minus not-applicable. */
  applicable: number;
  /** Rows that are fail, partial or unknown. */
  belowPass: number;
  /** Below-pass rows with a current ruling. */
  ruled: number;
  /** Below-pass rows with no ruling at all (a row that was not run on the exemplar is one). */
  unruled: string[];
  /** Below-pass rows whose ruling was written against another note. */
  stale: string[];
  /** Below-pass rows whose ruling is "open". */
  open: string[];
  /** Below-pass rows ruled "instrument-gap". */
  instrumentGaps: string[];
  instrumentGapShare: number;
  /** floor(INSTRUMENT_GAP_CEILING x applicable). */
  instrumentGapLimit: number;
  reasons: string[];
}

const BELOW_PASS: readonly VerdictStatus[] = ["fail", "partial", "unknown"];

export function exemplarControl(run: ControlInput, ceiling = INSTRUMENT_GAP_CEILING): ExemplarControl {
  const empty = { applicable: 0, belowPass: 0, ruled: 0, unruled: [], stale: [], open: [], instrumentGaps: [], instrumentGapShare: 0, instrumentGapLimit: 0 };
  if (!run.loaded || !run.score) return { ok: false, ...empty, reasons: [`not run: ${run.note}`] };
  const applicable = run.score.applicable;
  const unruled: string[] = [];
  const stale: string[] = [];
  const open: string[] = [];
  const instrumentGaps: string[] = [];
  let belowPass = 0;
  let ruled = 0;
  for (const [row, status] of Object.entries(run.score.perRow)) {
    if (!BELOW_PASS.includes(status)) continue;
    belowPass += 1;
    // A row with no verdict below pass (no criterion, or a criterion that was not run here) has no ruling.
    const verdict = run.verdicts.find((candidate) => candidate.criterion === row && BELOW_PASS.includes(candidate.status));
    if (!verdict) unruled.push(row);
    else if (verdict.open !== undefined) open.push(row);
    else if (verdict.stale !== undefined) stale.push(row);
    else if (verdict.settled === undefined) unruled.push(row);
    // A row that is still in the rubric and still below pass cannot be "criterion-fixed" or "row-dropped":
    // the ruling describes a state the run does not show, so it is stale until ruled again.
    else if (verdict.ruling === "criterion-fixed" || verdict.ruling === "row-dropped") stale.push(row);
    else {
      ruled += 1;
      // An unknown row is one bench could not measure, whatever its ruling says: "exemplar-fails" on a
      // row that was not measured is not evidence, so it counts against the ceiling as a gap.
      if (verdict.ruling === "instrument-gap" || status === "unknown") instrumentGaps.push(row);
    }
  }
  const instrumentGapLimit = Math.floor(ceiling * applicable + 1e-9);
  const instrumentGapShare = applicable ? instrumentGaps.length / applicable : 0;
  const reasons: string[] = [];
  if (applicable === 0) reasons.push("no applicable row");
  if (unruled.length) reasons.push(`${unruled.length} below-pass rows have no ruling`);
  if (stale.length) reasons.push(`${stale.length} rulings are stale`);
  if (open.length) reasons.push(`${open.length} rulings are open`);
  if (instrumentGaps.length > instrumentGapLimit) reasons.push(`${instrumentGaps.length} instrument-gap rows are ${(instrumentGapShare * 100).toFixed(1)}% of ${applicable} applicable rows, over the ${(ceiling * 100).toFixed(0)}% ceiling (at most ${instrumentGapLimit})`);
  return { ok: reasons.length === 0, applicable, belowPass, ruled, unruled, stale, open, instrumentGaps, instrumentGapShare, instrumentGapLimit, reasons };
}

export function controlLine(control: ExemplarControl): string {
  if (control.applicable === 0 && control.reasons.length) return `control FAIL: ${control.reasons.join("; ")}`;
  const counts = `${control.applicable} applicable rows, ${control.belowPass} below pass (${control.ruled} ruled, ${control.open.length} open, ${control.stale.length} stale, ${control.unruled.length} unruled), ${control.instrumentGaps.length} instrument gaps (${(control.instrumentGapShare * 100).toFixed(1)}%, at most ${control.instrumentGapLimit})`;
  return control.ok ? `control PASS: ${counts}` : `control FAIL: ${counts}: ${control.reasons.join("; ")}`;
}

export interface ReferenceRun extends ControlInput {
  score?: { applicable: number; perRow: Record<string, VerdictStatus>; rows: number; pass: number; partial: number; fail: number; unknown: number; score: number; grade: ExemplarReference["grade"] };
  control?: ExemplarControl;
}

/** The reference entries of a control run: one per exemplar and area that was loaded and scored. */
export function referenceEntries(runs: readonly ReferenceRun[], measured: ExemplarReference["measured"], root?: string): ExemplarReference[] {
  return runs.flatMap((run) => {
    if (!run.loaded || !run.score) return [];
    const control = run.control ?? exemplarControl(run);
    return [
      {
        exemplar: run.exemplar,
        version: exemplarEntry(run.exemplar, root).source.version,
        area: run.area as ExemplarReference["area"],
        score: Number(run.score.score.toFixed(4)),
        grade: run.score.grade,
        rows: run.score.rows,
        applicable: run.score.applicable,
        pass: run.score.pass,
        partial: run.score.partial,
        fail: run.score.fail,
        unknown: run.score.unknown,
        belowPass: control.belowPass,
        unruled: control.unruled.length,
        stale: control.stale.length,
        open: control.open.length,
        instrumentGaps: control.instrumentGaps.length,
        instrumentGapShare: Number(control.instrumentGapShare.toFixed(4)),
        control: control.ok ? "pass" : "fail",
        reasons: control.reasons,
        measured,
      },
    ];
  });
}

/**
 * Write (or update, per exemplar and area) bench/data/exemplars/reference.json from a control run. An
 * exemplar this run asked for and could not load keeps its last score and the commit it was measured at,
 * but its control becomes "fail" with the reason: a reference line never claims a control result the
 * latest run of that exemplar did not see.
 */
export function writeReference(runs: readonly ReferenceRun[], measured: ExemplarReference["measured"], root?: string): ReferenceFile {
  const fresh = referenceEntries(runs, measured, root);
  const key = (entry: ExemplarReference) => `${entry.area}/${entry.exemplar}`;
  const notRun = new Map(runs.filter((run) => !run.loaded || !run.score).map((run) => [`${run.area}/${run.exemplar}`, run.note]));
  const kept = (loadReference(root)?.exemplars ?? [])
    .filter((entry) => !fresh.some((candidate) => key(candidate) === key(entry)))
    .map((entry) => (notRun.has(key(entry)) ? { ...entry, control: "fail" as const, reasons: [`not run: ${notRun.get(key(entry))}`] } : entry));
  const file: ReferenceFile = { schema: "bench.exemplar-reference/v1", instrumentGapCeiling: INSTRUMENT_GAP_CEILING, exemplars: [...kept, ...fresh].sort((a, b) => key(a).localeCompare(key(b))) };
  const path = dataPath(REFERENCE_PATH, root);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
  return file;
}
