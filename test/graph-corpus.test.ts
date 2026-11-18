// The differential test of test/graph-differential.test.ts on pinned corpus specs, plus what the graph
// costs on them. Opt-in: LOCKSTEP_CORPUS_SPECS names a JSON file mapping spec ids to spec paths (the
// 15-spec smoke after `corpus-gate fetch --smoke`). Counts are committed per id in
// test/fixtures/graph-deltas/<id>.json; LOCKSTEP_UPDATE_GRAPH_DELTAS=1 rewrites them.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { lowerApi } from "../src/graph/lower.js";
import { KEYWORD_NOT_CONSUMED } from "../src/graph/schema.js";
import { loadApi } from "../src/source/load.js";
import { compareSpec, isQuiet, measuredDeltas, pathText, readExpectedDeltas, writeExpectedDeltas } from "./support/graph-diff.js";
import { deltaCounts } from "./support/parse-v1/deltas.js";

const LIST = process.env.LOCKSTEP_CORPUS_SPECS;
const UPDATE = process.env.LOCKSTEP_UPDATE_GRAPH_DELTAS === "1";

describe.runIf(Boolean(LIST))("graph on the corpus specs", () => {
  // vitest collects a skipped describe too, so the list is read only when it is named.
  const specs = LIST ? Object.entries(JSON.parse(readFileSync(LIST, "utf8")) as Record<string, string>) : [];

  for (const [id, file] of specs) {
    it(`${id}: intended deltas only, counted, and what lowering costs`, () => {
      const comparison = compareSpec(file);
      const { counts, unexplained } = deltaCounts(comparison.entries, comparison.context);
      expect(unexplained.map((entry) => `${pathText(entry.path)}: ${JSON.stringify(entry.a)?.slice(0, 120)} -> ${JSON.stringify(entry.b)?.slice(0, 120)}`)).toEqual([]);
      expect(comparison.operations.graph).toBeGreaterThanOrEqual(comparison.operations.v1);
      const measured = measuredDeltas(id, comparison, counts);
      if (UPDATE) writeExpectedDeltas(id, measured);
      const expected = readExpectedDeltas(id);
      if (expected) expect(measured).toEqual(expected);
      else expect(isQuiet(measured), `${id} has deltas and no committed counts`).toBe(true);

      // A fresh lowering for the cost numbers (the comparison above also ran v1 and the legacy view).
      const text = readFileSync(file, "utf8");
      const doc = loadApi(file, { text });
      const start = performance.now();
      const graph = lowerApi(doc);
      const ms = performance.now() - start;
      const rss = process.memoryUsage().rss;
      const decls = [...graph.types.values()];
      const components = decls.filter((decl) => decl.origin === "component").length;
      const groups = new Set(decls.filter((decl) => decl.sameAs).map((decl) => decl.sameAs)).size;
      const notConsumed = graph.diagnostics.filter((row) => row.code === KEYWORD_NOT_CONSUMED);
      console.log(JSON.stringify({
        id,
        decls: { components, inline: decls.length - components, sameAsGroups: groups },
        operations: comparison.operations,
        keywordNotConsumed: notConsumed.length,
        keywordNotConsumedAt: notConsumed.slice(0, 40).map((row) => row.pointer),
        lowerMs: Math.round(ms),
        rssMb: Math.round(rss / 1e6),
        deltas: measured.counts,
        normalized: measured.normalized,
        masked: comparison.masked,
      }));
    }, 120_000);
  }
});
