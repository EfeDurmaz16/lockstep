#!/usr/bin/env node
// One-time extraction of the 2026-11-17 regrade verdicts per rubric row and kit into
// bench/data/calibration/2026-11-17/<area>.json, the cells `bench calibrate` compares bench's own
// verdicts with. Run from the repo root:
//   node bench/truth/import/calibration.mjs <regrade-dir>
// A cell is one rubric row on one column of a regrade table (a kit, or the worst-of column). The
// parser takes every table row whose first cell starts with a row id of the area's rubric.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const regrade = process.argv[2];
if (!regrade) throw new Error("usage: calibration.mjs <regrade-dir>");
const root = process.cwd();
const OUT = join(root, "bench", "data", "calibration", "2026-11-17");
mkdirSync(OUT, { recursive: true });
const REPORT = { "ts-sdk": "grade-ts-sdk.md", "py-sdk": "grade-py-sdk.md", "go-sdk": "grade-go-sdk.md", cli: "grade-cli.md", mcp: "grade-mcp.md", docs: "grade-docs.md", "check-engine": "check-engine.md", "change-impact": "change-impact.md", "published-audit": "published-sdk-audit.md", "fleet-report": "fleet-report.md", "drift-matrix": "drift-matrix.md", "ci-github": "ci-github.md", "cold-start": "cold-start.md", security: "security.md", architecture: "architecture.md" };
const VERDICT = (cell) => {
  const text = cell.replace(/\*\*/g, "").trim().toUpperCase();
  if (/^(N\/A|NA|N\.A\.)\b/.test(text)) return "na";
  if (/^PASS\b/.test(text)) return "pass";
  if (/^(PARTIAL|PART)\b/.test(text)) return "partial";
  if (/^FAIL\b/.test(text)) return "fail";
  return undefined;
};
/** lockstep: a Lockstep kit at 9338690 (or the worst-of column "New"); old: the same at fa44b9b;
 * exemplar: a rival or hand-made SDK the regrade graded for comparison; verification: the second grader's columns. */
function kindOf(name) {
  if (/^(report|my call|verdict)$/i.test(name)) return "verification";
  if (/\bold\b|\bbefore\b/i.test(name)) return "old";
  // Short kit columns: H, Rs, O (py-sdk), New H, New A, New G (go-sdk), Now (mcp worst-of).
  if (/lockstep|^new\b|^now$|^(h|rs|o|a|g|hz|gh)$|^(harbor|resend|github|hetzner|adyen|steel|openai|widget)( new)?$/i.test(name)) return "lockstep";
  return "exemplar";
}
const split = (line) => line.split("|").slice(1, -1).map((cell) => cell.trim());
const summary = [];
for (const [area, file] of Object.entries(REPORT)) {
  const rows = JSON.parse(readFileSync(join(root, "bench", "data", "rubrics", `${area}.json`), "utf8")).rows.map((row) => row.id.split("/")[1]);
  const lines = readFileSync(join(regrade, file), "utf8").split("\n");
  const cells = [];
  let header = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.startsWith("|")) {
      header = [];
      continue;
    }
    if (!header.length) {
      header = split(line);
      index += 1; // the --- separator
      continue;
    }
    const parts = split(line);
    const first = parts[0].replace(/[★*]/g, " ").trim().split(/\s+/)[0];
    if (!rows.includes(first)) continue;
    // A column holds a verdict when its cell starts with one; the first column with prose ends the run.
    for (let column = 1; column < parts.length; column += 1) {
      const raw = parts[column];
      // Docs tables put several kits in one cell: "FAIL / FAIL / FAIL".
      const pieces = raw.includes(" / ") ? raw.split(" / ") : [raw];
      pieces.forEach((piece, at) => {
        const verdict = VERDICT(piece);
        if (!verdict) return;
        const name = (header[column] ?? `column ${column}`).replace(/\*\*/g, "").trim();
        cells.push({ row: `${area}/${first}`, subject: pieces.length > 1 ? `${name} #${at + 1}` : name, kind: kindOf(name), regrade: verdict, source: `regrade/${file}:${index + 1}` });
      });
    }
  }
  const unique = [...new Map(cells.map((cell) => [`${cell.row}\0${cell.subject}\0${cell.source}`, cell])).values()];
  const covered = new Set(unique.map((cell) => cell.row));
  writeFileSync(
    join(OUT, `${area}.json`),
    `${JSON.stringify(
      {
        schema: "bench.calibration/v1",
        area,
        report: `experiments/research/2026-11-17/regrade/${file}`,
        extractedBy: "bench/truth/import/calibration.mjs",
        note: unique.length
          ? "One cell per rubric row and regrade column. Columns are the regrade's kits or its worst-of column, as the table header names them."
          : "The regrade report grades this area by its own findings, not by rubric row (the system rubrics were written from its 'what still blocks an A' table afterwards), so there is no per-row cell to compare. Calibration for this area starts at the first bench run that a second grader reviews.",
        rows: rows.length,
        rowsWithCells: covered.size,
        cells: unique,
      },
      null,
      2,
    )}\n`,
  );
  summary.push(`${area} ${unique.length} cells on ${covered.size}/${rows.length} rows`);
}
process.stdout.write(`${summary.join("\n")}\n`);
