// The PR 6 scorers by the name bench/data/gates/pr6.json gives them, and the loop that checks the
// rows with PR 2's judge and printers (bench/gates/check.ts). PR 2's checker has a closed scorer
// table, so `gate --pr 6` there reports every row as cannot-run until it reads this table (C0 core
// change request); `node dist/bench/gates/pr6/cli.js gate` runs them now.
import { CannotScore } from "../../truth/tools/org.js";
import { judge, type GateFile, type GateResult } from "../check.js";
import { Pr6Context, type Pr6Inputs, type Pr6Scorer } from "./context.js";
import { corpusCompile } from "./corpus.js";
import { descriptorParity, kitTestFailures, kitTestsPerOperation, linesPerOperation, runtimeIdentity, singleFiles } from "./kits.js";
import { anchorRatio, githubGenerate, largestEmittedFile, pythonImport, sizeRow } from "./perf.js";
import { deletedPaths, packRule, templateLines, textPatching } from "./source.js";
import { divergence, forwardCompat, vectorsBite, vectorsKit, vectorsRuntime } from "./vectors.js";

export interface Pr6Options {
  /** G6-05 on these spec ids only: a probe of the scorer, printed as a subset, never a gate result. */
  corpusSubset?: readonly string[];
}

export function pr6Scorers(options: Pr6Options = {}): Record<string, Pr6Scorer> {
  return {
    "vectors-kit": vectorsKit,
    "vectors-runtime": vectorsRuntime,
    "vectors-bite": vectorsBite,
    divergence,
    "corpus-compile": corpusCompile(options.corpusSubset),
    "github-generate-wall": githubGenerate("wall"),
    "github-generate-rss": githubGenerate("rss"),
    "anchor-ratio": anchorRatio,
    "lines-per-op-ts": linesPerOperation("ts"),
    "lines-per-op-python": linesPerOperation("python"),
    "lines-per-op-go": linesPerOperation("go"),
    "size-stripe-rss": sizeRow("stripe", "rss"),
    "size-cloudflare-rss": sizeRow("cloudflare", "rss"),
    "size-cloudflare-wall": sizeRow("cloudflare", "wall"),
    "size-largest-file": largestEmittedFile,
    "python-import-package": pythonImport("package"),
    "python-import-largest-module": pythonImport("largest-module"),
    "template-lines": templateLines,
    "text-patching": textPatching,
    "forward-compat": forwardCompat,
    "pack-rule": packRule,
    "single-files": singleFiles,
    "runtime-identity": runtimeIdentity,
    "descriptor-parity": descriptorParity,
    "kit-tests-per-op": kitTestsPerOperation,
    "kit-test-failures": kitTestFailures,
    "deleted-paths": deletedPaths,
  };
}

/** Runs the rows (all, or the ids given) in file order. A row whose scorer is missing cannot run. */
export async function checkPr6(file: GateFile, ids: readonly string[] | "all", inputs: Pr6Inputs, options: Pr6Options = {}): Promise<GateResult[]> {
  const unknown = ids === "all" ? [] : ids.filter((id) => !file.rows.some((row) => row.id === id));
  if (unknown.length) throw new Error(`no gate row ${unknown.join(", ")} in PR ${file.pr} (rows: ${file.rows.map((row) => row.id).join(", ")})`);
  const rows = ids === "all" ? file.rows : file.rows.filter((row) => ids.includes(row.id));
  const scorers = pr6Scorers(options);
  const ctx = new Pr6Context(inputs);
  const results: GateResult[] = [];
  try {
    for (const row of rows) {
      if (row.scorer === "founder") {
        results.push({ row, status: "founder" });
        continue;
      }
      const scorer = scorers[row.scorer];
      if (!scorer) {
        results.push({ row, status: "cannot-run", why: `no scorer named ${row.scorer}` });
        continue;
      }
      inputs.log?.(`${row.id}: ${row.scorer}`);
      try {
        const measure = await scorer(ctx);
        results.push({ row, status: judge(row, measure) ? "met" : "not-met", measure });
      } catch (error) {
        if (!(error instanceof CannotScore)) throw error;
        results.push({ row, status: "cannot-run", why: error.message });
      }
    }
  } finally {
    ctx.dispose();
  }
  return results;
}
