import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvidenceClass } from "./types.js";
import { isEvidenceClass } from "./evidence.js";

/** Measured precision of one finding kind at one evidence class, from the labeled corpus. */
export interface PrecisionCell {
  kind: string;
  evidenceClass: EvidenceClass;
  n: number;
  defect: number;
  trueNotDefect: number;
  false: number;
  /** Wilson lower bound of defect / n. */
  lowerBound: number;
}

export interface PrecisionTable {
  schema: "lockstep.precision/v1";
  corpusHash: string;
  date: string;
  /** Which build's outputs the numbers describe: recorded regrade outputs of an old commit, or a live run. */
  outputs?: string;
  cells: PrecisionCell[];
}

const EMPTY: PrecisionTable = { schema: "lockstep.precision/v1", corpusHash: "", date: "", cells: [] };

/** The nearest directory above this file that holds a package.json: the repo root from src, and from dist/src. */
function defaultPackageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    dir = parent;
  }
}

function emptyTable(): PrecisionTable {
  return { ...EMPTY, cells: [] };
}

/**
 * Reads <packageRoot>/src/data/precision.json. A missing or empty file is an empty table (no kind has a measured
 * precision yet). A file with the wrong schema or a malformed cell throws: a precision claim from a broken file is
 * worse than none.
 */
export function loadPrecision(packageRootDir: string = defaultPackageRoot()): PrecisionTable {
  const path = join(packageRootDir, "src", "data", "precision.json");
  if (!existsSync(path)) return emptyTable();
  const text = readFileSync(path, "utf8");
  if (!text.trim()) return emptyTable();
  const parsed = JSON.parse(text) as Partial<PrecisionTable>;
  if (parsed.schema !== "lockstep.precision/v1") throw new Error(`${path}: schema must be lockstep.precision/v1`);
  const cells = Array.isArray(parsed.cells) ? parsed.cells : [];
  for (const [index, cell] of cells.entries()) {
    const bad =
      !cell ||
      typeof cell.kind !== "string" ||
      !isEvidenceClass(cell.evidenceClass) ||
      ![cell.n, cell.defect, cell.trueNotDefect, cell.false, cell.lowerBound].every((value) => typeof value === "number" && Number.isFinite(value));
    if (bad) throw new Error(`${path}: cell ${index} is malformed`);
  }
  return { schema: "lockstep.precision/v1", corpusHash: String(parsed.corpusHash ?? ""), date: String(parsed.date ?? ""), ...(typeof parsed.outputs === "string" ? { outputs: parsed.outputs } : {}), cells };
}

export function precisionFor(table: PrecisionTable, kind: string, evidenceClass: EvidenceClass): PrecisionCell | undefined {
  return table.cells.find((cell) => cell.kind === kind && cell.evidenceClass === evidenceClass);
}
