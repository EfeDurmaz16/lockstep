// The precision ledger and the show rule (design PR 10 sections 3.6 and 4.6). A judged finding is shown only when
// the labeled corpus measured its kind well enough at its evidence class: high needs 100 labels, a point estimate of
// 0.95 and a Wilson lower bound of 0.88; medium needs 60 labels and a lower bound of 0.80. Labels pool over the
// asked evidence class and every weaker one, never a stronger one, and the asked class's own cell can veto.
import { EVIDENCE_CLASSES, loadPrecision, type EvidenceClass, type PrecisionTable, type Severity } from "../../findings/index.js";
import { wilsonLower } from "../../stats/index.js";
import { judgedKindOfName, KINDS, type JudgedKind } from "./kinds.js";

export interface ShowRule {
  minLabels: number;
  minPoint?: number;
  minLower: number;
}

/** PLAN section 12. 95 of 100 passes high (lower bound 0.888). 55 of 60 passes medium (0.819). 30 of 30 passes neither. */
export const SHOW_RULES: Readonly<{ high: Readonly<ShowRule>; medium: Readonly<ShowRule> }> = Object.freeze({
  high: Object.freeze({ minLabels: 100, minPoint: 0.95, minLower: 0.88 }),
  medium: Object.freeze({ minLabels: 60, minLower: 0.8 }),
});

/** The asked class's own cell hides the kind when it holds at least this many labels and a defect share under the bar. */
export const OWN_CELL_RULE: Readonly<{ minLabels: number; minShare: number }> = Object.freeze({ minLabels: 20, minShare: 0.8 });

export interface LedgerCell {
  kind: JudgedKind;
  /** The class asked for. */
  evidenceClass: EvidenceClass;
  /** The classes whose labels were summed (the asked class and every weaker one that had a cell), strongest first. */
  pooled: EvidenceClass[];
  n: number;
  defect: number;
  trueNotDefect: number;
  false: number;
  /** defect / n; 0 when n is 0. */
  point: number;
  /** wilsonLower(defect, n) from src/stats. */
  lowerBound: number;
}

export type LedgerRuling =
  | { show: true; severity: Severity; demotedFrom?: Severity; cell: LedgerCell }
  | { show: false; why: "no-labels" | "too-few-labels" | "below-bar" | "own-cell-contradicts"; cell?: LedgerCell; need: string };

export interface Ledger {
  readonly table: PrecisionTable;
  cellFor(kind: JudgedKind, evidenceClass: EvidenceClass): LedgerCell;
  /** `asked` is the producer's severity after the kind cap. critical is treated as high. low and info use the medium rule. */
  rule(kind: JudgedKind, evidenceClass: EvidenceClass, asked: Severity): LedgerRuling;
  /** For the report: kinds with at least one passing cell, and kinds with none, with what they have and what they need. */
  summary(): {
    reliable: Array<{ kind: JudgedKind; best: LedgerCell; at: "high" | "medium" }>;
    notYetReliable: Array<{ kind: JudgedKind; have: LedgerCell | undefined; need: string }>;
  };
}

type Counts = Pick<LedgerCell, "n" | "defect" | "trueNotDefect" | "false">;
interface MappedCell extends Counts {
  kind: JudgedKind;
  evidenceClass: EvidenceClass;
}

const rank = (evidenceClass: EvidenceClass): number => EVIDENCE_CLASSES.indexOf(evidenceClass);
const isCount = (value: number): boolean => Number.isInteger(value) && value >= 0;
const fixed = (value: number): string => value.toFixed(3);

/** Throws when a cell's counts are not whole numbers that add up: a precision claim from a broken table is worse than none. */
function checkTable(table: PrecisionTable): void {
  if (table.schema !== "lockstep.precision/v1") throw new Error(`precision table: schema must be lockstep.precision/v1, got ${String(table.schema)}`);
  for (const [index, cell] of table.cells.entries()) {
    const counts = [cell.n, cell.defect, cell.trueNotDefect, cell.false];
    if (!counts.every(isCount)) throw new Error(`precision table: cell ${index} (${cell.kind}) has a count that is not a whole number`);
    if (cell.defect + cell.trueNotDefect + cell.false !== cell.n) throw new Error(`precision table: cell ${index} (${cell.kind}) has defect, true-not-defect and false that do not add up to n`);
    if (rank(cell.evidenceClass) === -1) throw new Error(`precision table: cell ${index} (${cell.kind}) has an unknown evidence class`);
  }
}

function sum(cells: readonly Counts[]): Counts {
  const out: Counts = { n: 0, defect: 0, trueNotDefect: 0, false: 0 };
  for (const cell of cells) {
    out.n += cell.n;
    out.defect += cell.defect;
    out.trueNotDefect += cell.trueNotDefect;
    out.false += cell.false;
  }
  return out;
}

function passesHigh(cell: LedgerCell): boolean {
  const rule = SHOW_RULES.high;
  return cell.n >= rule.minLabels && cell.point >= (rule.minPoint ?? 0) && cell.lowerBound >= rule.minLower;
}

function passesMedium(cell: LedgerCell): boolean {
  const rule = SHOW_RULES.medium;
  return cell.n >= rule.minLabels && cell.point >= (rule.minPoint ?? 0) && cell.lowerBound >= rule.minLower;
}

/** The lower of the asked severity and medium. */
function atMostMedium(asked: Severity): Severity {
  return asked === "critical" || asked === "high" ? "medium" : asked;
}

/** Default: loadPrecision() from src/findings. A table with no cells makes every finding-basis kind hidden. Throws on a malformed table. */
export function openLedger(table: PrecisionTable = loadPrecision()): Ledger {
  checkTable(table);
  const mapped: MappedCell[] = [];
  for (const cell of table.cells) {
    const kind = judgedKindOfName(cell.kind);
    if (kind) mapped.push({ kind, evidenceClass: cell.evidenceClass, n: cell.n, defect: cell.defect, trueNotDefect: cell.trueNotDefect, false: cell.false });
  }

  const cellFor = (kind: JudgedKind, evidenceClass: EvidenceClass): LedgerCell => {
    const asked = rank(evidenceClass);
    if (asked === -1) throw new Error(`unknown evidence class ${String(evidenceClass)}`);
    const rows = mapped.filter((cell) => cell.kind === kind && rank(cell.evidenceClass) >= asked);
    const counts = sum(rows);
    const pooled = [...new Set(rows.map((cell) => cell.evidenceClass))].sort((a, b) => rank(a) - rank(b));
    return { kind, evidenceClass, pooled, ...counts, point: counts.n ? counts.defect / counts.n : 0, lowerBound: wilsonLower(counts.defect, counts.n) };
  };

  const rule = (kind: JudgedKind, evidenceClass: EvidenceClass, asked: Severity): LedgerRuling => {
    const cell = cellFor(kind, evidenceClass);
    if (cell.n === 0) return { show: false, why: "no-labels", cell, need: `${SHOW_RULES.medium.minLabels} labels of ${kind} at ${evidenceClass} or a weaker class; there are none` };
    const own = sum(mapped.filter((row) => row.kind === kind && row.evidenceClass === evidenceClass));
    if (own.n >= OWN_CELL_RULE.minLabels && own.defect / own.n < OWN_CELL_RULE.minShare) {
      return { show: false, why: "own-cell-contradicts", cell, need: `${kind} at ${evidenceClass} alone measures ${own.defect} of ${own.n} defects (${fixed(own.defect / own.n)}); the bar for its own cell is ${OWN_CELL_RULE.minShare.toFixed(2)}` };
    }
    let demotedFrom: Severity | undefined;
    if (asked === "critical" || asked === "high") {
      if (passesHigh(cell)) return { show: true, severity: "high", cell };
      demotedFrom = "high";
    }
    if (passesMedium(cell)) return { show: true, severity: atMostMedium(asked), ...(demotedFrom ? { demotedFrom } : {}), cell };
    if (cell.n < SHOW_RULES.medium.minLabels) return { show: false, why: "too-few-labels", cell, need: `${SHOW_RULES.medium.minLabels - cell.n} more labels (have ${cell.n}, need ${SHOW_RULES.medium.minLabels})` };
    return { show: false, why: "below-bar", cell, need: `lower bound ${fixed(cell.lowerBound)}, bar ${SHOW_RULES.medium.minLower.toFixed(2)}` };
  };

  const summary: Ledger["summary"] = () => {
    const reliable: ReturnType<Ledger["summary"]>["reliable"] = [];
    const notYetReliable: ReturnType<Ledger["summary"]>["notYetReliable"] = [];
    for (const row of KINDS) {
      if (row.basis !== "finding") continue;
      let best: { best: LedgerCell; at: "high" | "medium" } | undefined;
      for (const evidenceClass of EVIDENCE_CLASSES) {
        const high = rule(row.kind, evidenceClass, "high");
        if (!high.show) continue;
        if (high.severity === "high") {
          best = { best: high.cell, at: "high" };
          break;
        }
        best ??= { best: high.cell, at: "medium" };
      }
      if (best) {
        reliable.push({ kind: row.kind, ...best });
        continue;
      }
      // Asking at the strongest class pools every label of the kind.
      const all = cellFor(row.kind, EVIDENCE_CLASSES[0]!);
      notYetReliable.push({
        kind: row.kind,
        have: all.n ? all : undefined,
        need: all.n ? `${SHOW_RULES.medium.minLabels} labels with a lower bound of at least ${SHOW_RULES.medium.minLower.toFixed(2)}; have ${all.n} (${all.defect} defects, lower bound ${fixed(all.lowerBound)})` : `${SHOW_RULES.medium.minLabels} labels; there are none`,
      });
    }
    return { reliable, notYetReliable };
  };

  return { table, cellFor, rule, summary };
}
