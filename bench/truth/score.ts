// Score one tool on one labeled data set: recall over the expected findings, precision on the
// defect class over the shown findings that carry a label, per kind and evidence class.
import { wilson, wilsonLower } from "../../src/stats/index.js";
import { matches } from "./match.js";
import type { KindCell, LabelClass, LabelFile, ScoredFinding, ToolScore, TruthOutput } from "./types.js";

const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1, info: 0 } as const;

function cellKey(kind: string, evidenceClass: string): string {
  return `${kind}\0${evidenceClass}`;
}

export function addToCell(cells: Map<string, KindCell>, kind: string, evidenceClass: KindCell["evidenceClass"], label: LabelClass): void {
  const key = cellKey(kind, evidenceClass);
  const cell = cells.get(key) ?? { kind, evidenceClass, n: 0, defect: 0, trueNotDefect: 0, false: 0, lowerBound: 0 };
  cell.n += 1;
  if (label === "defect") cell.defect += 1;
  else if (label === "true-not-defect") cell.trueNotDefect += 1;
  else cell.false += 1;
  cells.set(key, cell);
}

export function finishCells(cells: Map<string, KindCell>): KindCell[] {
  return [...cells.values()]
    .map((cell) => ({ ...cell, lowerBound: round(wilsonLower(cell.defect, cell.n)) }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.evidenceClass.localeCompare(b.evidenceClass));
}

export function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * outputs maps a case id to what the tool produced on it. A case with no output is listed in
 * notRun and counts in neither recall nor precision. A shown finding that no judged label matches
 * is unjudged: it is counted, and never as correct.
 */
export function scoreTool(file: LabelFile, outputs: ReadonlyMap<string, TruthOutput>, mode: ToolScore["mode"] = "recorded"): ToolScore {
  const cells = new Map<string, KindCell>();
  const notRun: string[] = [];
  const notes: string[] = [];
  let ran = 0;
  let expected = 0;
  let found = 0;
  let expectedDefect = 0;
  let foundDefect = 0;
  let severityRight = 0;
  let severityLabeled = 0;
  let judgedShown = 0;
  let unjudged = 0;
  const counts = { defect: 0, "true-not-defect": 0, false: 0 } as Record<LabelClass, number>;
  let byFindings = false;
  let byVerdicts = false;

  for (const labelCase of file.cases) {
    const output = outputs.get(labelCase.id);
    if (!output || (!output.findings && !output.caught)) {
      notRun.push(labelCase.id);
      continue;
    }
    ran += 1;
    if (output.findings) byFindings = true;
    if (output.caught) byVerdicts = true;
    const shown: ScoredFinding[] = output.findings ?? [];
    for (const want of labelCase.expect) {
      expected += 1;
      if (want.class === "defect") expectedDefect += 1;
      const hits = shown.filter((finding) => matches(finding, want.match));
      const caught = hits.length > 0 || output.caught?.[want.id] === true;
      if (!caught) continue;
      found += 1;
      if (want.class === "defect") foundDefect += 1;
      if (want.severity && hits.length) {
        severityLabeled += 1;
        if (hits.some((finding) => SEVERITY_RANK[finding.severity] === SEVERITY_RANK[want.severity!])) severityRight += 1;
      }
    }
    for (const finding of shown) {
      const label = labelCase.judged.find((judged) => matches(finding, judged.match));
      if (!label) {
        unjudged += 1;
        continue;
      }
      judgedShown += 1;
      counts[label.class] += 1;
      // Cells are keyed by what was shown, so a reader of precision.json finds a finding's cell by its own kind.
      addToCell(cells, finding.kind, finding.evidenceClass, label.class);
    }
  }
  if (notRun.length) notes.push(`${notRun.length} of ${file.cases.length} cases have no output in ${mode} mode`);
  if (unjudged) notes.push(`${unjudged} shown findings carry no label and are not counted as correct`);
  return {
    tool: file.tool,
    dataset: file.id,
    level: file.level,
    mode,
    basis: byFindings && byVerdicts ? "mixed" : byVerdicts ? "verdicts" : "findings",
    cases: file.cases.length,
    ran,
    expected,
    found,
    recall: expected ? round(found / expected) : 0,
    recallInterval: roundInterval(wilson(found, expected)),
    expectedDefect,
    foundDefect,
    severityRight,
    severityLabeled,
    judgedShown,
    defect: counts.defect,
    trueNotDefect: counts["true-not-defect"],
    false: counts.false,
    precisionDefect: roundInterval(wilson(counts.defect, judgedShown)),
    precisionTrue: roundInterval(wilson(counts.defect + counts["true-not-defect"], judgedShown)),
    unjudged,
    byKind: finishCells(cells),
    inPrecision: true,
    notRun,
    notes,
  };
}

function roundInterval<T extends { point: number; lower: number; upper: number; n: number }>(interval: T): T {
  return { ...interval, point: round(interval.point), lower: round(interval.lower), upper: round(interval.upper) };
}
