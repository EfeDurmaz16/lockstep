// The PR 7 scorers by the name bench/data/gates/pr7.json gives them, and the loop that checks the rows
// with PR 2's judge and printers (bench/gates/check.ts). PR 2's checker has a closed scorer table, so
// `gate --pr 7` there reports every row as cannot-run until it reads this table (a core change
// request); `node dist/bench/gates/pr7/cli.js gate` runs them now.
import { readFileSync } from "node:fs";
import { dataPath } from "../../core/paths.js";
import { CannotScore } from "../../truth/tools/org.js";
import { judge, readGateFile, type GateResult } from "../check.js";
import { install, toolDescriptions, toolHints } from "./agent.js";
import { aliases, injection, pagedLists } from "./cli-behavior.js";
import { labeledUnconsented, moneyUnapproved, safetySplit } from "./consent.js";
import { Pr7Context, type Pr7GateFile, type Pr7Inputs, type Pr7Scorer } from "./context.js";
import { fences, pagerClaims } from "./docs.js";
import { exampleValues } from "./examples.js";
import { boundProbe, bounds, conformance, toolListTokens } from "./mcp.js";
import { cliExamples, parityCells, parityExcluded, parityWall } from "./parity.js";
import { perfDue, stripeRow } from "./perf.js";
import { rubricArea, rubricBuyerFirst } from "./rubric.js";
import { runtimeStrings } from "./source.js";
import { longVerbs, mcpSize, standardVerbs } from "./surface.js";

export const PR7_SCORERS: Readonly<Record<string, Pr7Scorer>> = {
  conformance,
  "safety-split": safetySplit,
  "money-unapproved": moneyUnapproved,
  "labeled-unconsented": labeledUnconsented,
  "example-values": exampleValues,
  fences,
  "parity-cells": parityCells,
  "parity-excluded": parityExcluded,
  "pager-claims": pagerClaims,
  "cli-examples": cliExamples,
  "standard-verbs": standardVerbs,
  "long-verbs": longVerbs,
  "paged-lists": pagedLists,
  "tool-list-tokens": toolListTokens,
  "bound-probe": boundProbe,
  bounds,
  "mcp-size": mcpSize,
  "stripe-rss": stripeRow("rss"),
  "stripe-twice": stripeRow("twice"),
  "perf-due": perfDue,
  install,
  "tool-hints": toolHints,
  "tool-descriptions": toolDescriptions,
  injection,
  "runtime-strings": runtimeStrings,
  aliases,
  "parity-wall": parityWall,
  "rubric-cli": rubricArea("cli"),
  "rubric-mcp": rubricArea("mcp"),
  "rubric-docs": rubricArea("docs"),
  "rubric-buyer-first": rubricBuyerFirst,
};

/** bench/data/gates/pr7.json with the parts beside the rows checked. */
export function readPr7GateFile(root: string): Pr7GateFile {
  const path = dataPath("gates/pr7.json", root);
  const rows = readGateFile(path);
  const file = { ...(JSON.parse(readFileSync(path, "utf8")) as Pr7GateFile), rows: rows.rows };
  if (file.pr !== 7 || !Array.isArray(file.kits) || !Array.isArray(file.installKits) || !file.conformance?.commit || !file.labels) throw new Error(`${path}: needs pr 7, kits, installKits, conformance and labels`);
  return file;
}

/**
 * Runs the rows (all, or the ids given) in file order. A row whose scorer is missing, or whose input
 * does not exist yet (CannotScore), cannot run. Any other error of a scorer (a kit server that crashed,
 * a bench bug) makes the row not met with the error in its note and the stack on the log: never met,
 * never a crash of the whole check.
 */
export async function checkPr7(file: Pr7GateFile, ids: readonly string[] | "all", inputs: Pr7Inputs, scorers: Readonly<Record<string, Pr7Scorer>> = PR7_SCORERS): Promise<GateResult[]> {
  const unknown = ids === "all" ? [] : ids.filter((id) => !file.rows.some((row) => row.id === id));
  if (unknown.length) throw new Error(`no gate row ${unknown.join(", ")} in PR ${file.pr} (rows: ${file.rows.map((row) => row.id).join(", ")})`);
  const rows = ids === "all" ? file.rows : file.rows.filter((row) => ids.includes(row.id));
  const ctx = new Pr7Context(inputs, file);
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
        if (error instanceof CannotScore) {
          results.push({ row, status: "cannot-run", why: error.message });
          continue;
        }
        inputs.log?.(`${row.id}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
        results.push({ row, status: "not-met", measure: { value: Number.NaN, unit: "count", lines: [], notes: [`the scorer failed: ${error instanceof Error ? error.message : String(error)}`] } });
      }
    }
  } finally {
    ctx.dispose();
  }
  return results;
}
