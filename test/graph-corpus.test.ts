// The differential test of test/graph-differential.test.ts on pinned corpus specs, plus what the graph
// costs on them. Opt-in: LOCKSTEP_CORPUS_SPECS names a JSON file mapping spec ids to spec paths (the
// 15-spec smoke after `corpus-gate fetch --smoke`). Counts are committed per id in
// test/fixtures/graph-deltas/<id>.json; LOCKSTEP_UPDATE_GRAPH_DELTAS=1 rewrites them.
// LOCKSTEP_CORPUS_MEASURE_ONLY=1 skips the v1 comparison and only measures: the four large specs
// (Stripe, GitHub, Cloudflare, DocuSign) are measured this way, since v1 alone needs about 1.1 GB on Stripe.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { afterAll, describe, expect, it } from "vitest";
import { inspectModel } from "../src/commands/inspect.js";
import { graphDigest } from "../src/graph/hash.js";
import { indexGraph } from "../src/graph/index.js";
import { toLegacyIr } from "../src/graph/legacy.js";
import { lowerApi } from "../src/graph/lower.js";
import { KEYWORD_NOT_CONSUMED } from "../src/graph/schema.js";
import { graphLines, measureGraph, readGraph } from "../src/graph/serialize.js";
import type { ApiGraph, OperationNode } from "../src/graph/types.js";
import type { OperationKey } from "../src/match/key.js";
import { loadApi } from "../src/source/load.js";
import { compareSpec, isQuiet, measuredDeltas, pathText, productListMismatches, readExpectedDeltas, writeExpectedDeltas } from "./support/graph-diff.js";
import { deltaCounts } from "./support/parse-v1/deltas.js";
import { corpusSpecs } from "./support/corpus.js";

const SPECS = Object.entries(corpusSpecs("graph-corpus"));
// LOCKSTEP_GRAPH_SIZE_GATE=1 holds every listed spec to the AR-14 gate (graph.ndjson at most 1.5 times its
// input bytes, the list's total at most 100 MB); without it the size table is measured and printed only.
const SIZE_GATE = process.env.LOCKSTEP_GRAPH_SIZE_GATE === "1";
const UPDATE = process.env.LOCKSTEP_UPDATE_GRAPH_DELTAS === "1";
const MEASURE_ONLY = process.env.LOCKSTEP_CORPUS_MEASURE_ONLY === "1";

const mb = (bytes: number): number => Math.round(bytes / 1e5) / 10;

/** Pagination by scheme kind and source, "page/owner-hint": 37. */
function paginationKinds(graph: ApiGraph): Record<string, number> {
  const out: Record<string, number> = {};
  for (const node of graph.operations.values()) {
    if (!node.pagination) continue;
    const scheme = node.pagination.value.scheme;
    const nextless = scheme.kind === "cursor" && !scheme.nextPath.length ? " (no next path)" : "";
    const key = `${scheme.kind}${nextless}/${node.pagination.source}`;
    out[key] = (out[key] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** Operations whose owner-declared pagination differs from what inference reads with hints off. */
function hintDisagreements(graph: ApiGraph, unhinted: ApiGraph): { count: number; examples: string[] } {
  const rows: string[] = [];
  for (const node of graph.operations.values()) {
    if (node.pagination?.source !== "owner-hint") continue;
    const inferred = unhinted.operations.get(node.key as OperationKey)?.pagination;
    const declared = JSON.stringify({ scheme: node.pagination.value.scheme, items: node.pagination.value.itemsPath });
    const read = inferred ? JSON.stringify({ scheme: inferred.value.scheme, items: inferred.value.itemsPath }) : "none";
    if (declared !== read) rows.push(`${node.key}: hint ${declared} / inferred ${read}`);
  }
  return { count: rows.length, examples: rows.slice(0, 3) };
}

function hintNumbers(graph: ApiGraph): Record<string, number> {
  const ops = [...graph.operations.values()];
  const declaredPages = ops.filter((node) => node.pagination?.source === "owner-hint");
  const withTerminal = declaredPages.filter((node: OperationNode) => {
    const scheme = node.pagination!.value.scheme;
    return (scheme.kind === "page" && scheme.terminal !== "emptyPage") || (scheme.kind === "cursor" && scheme.nextPath.length > 0) || scheme.kind === "nextUrl" || scheme.kind === "offset";
  });
  return {
    operations: ops.length,
    groupAndMethod: ops.filter((node) => node.grouping.hints?.group && node.grouping.hints?.method).length,
    groupOnly: ops.filter((node) => node.grouping.hints?.group && !node.grouping.hints?.method).length,
    paginationDeclared: declaredPages.length,
    paginationDeclaredWithTerminal: withTerminal.length,
    typeNames: [...graph.types.values()].filter((decl) => decl.hints?.name).length,
  };
}

describe.runIf(SPECS.length > 0)("graph on the corpus specs", () => {
  // vitest collects a skipped describe too, so the list is read only when it is named.
  const specs = SPECS;

  for (const [id, file] of specs) {
    it(`${id}: intended deltas only, counted, and what lowering costs`, () => {
      let operations: { v1: number; graph: number } | undefined;
      let deltas: unknown;
      let normalized: unknown;
      if (!MEASURE_ONLY) {
        const comparison = compareSpec(file);
        const { counts, unexplained } = deltaCounts(comparison.entries, comparison.context);
        expect(unexplained.map((entry) => `${pathText(entry.path)}: ${JSON.stringify(entry.a)?.slice(0, 120)} -> ${JSON.stringify(entry.b)?.slice(0, 120)}`)).toEqual([]);
        expect(comparison.operations.graph).toBeGreaterThanOrEqual(comparison.operations.v1);
        const measured = measuredDeltas(id, comparison, counts);
        if (UPDATE) writeExpectedDeltas(id, measured);
        const expected = readExpectedDeltas(id);
        if (expected) expect(measured).toEqual(expected);
        else expect(isQuiet(measured), `${id} has deltas and no committed counts`).toBe(true);
        expect(productListMismatches(comparison)).toEqual([]);
        operations = comparison.operations;
        deltas = measured.counts;
        normalized = measured.normalized;
      }

      // A fresh lowering for the cost numbers (the comparison above also ran v1 and the legacy view).
      const rssStart = process.memoryUsage().rss;
      const text = readFileSync(file, "utf8");
      let start = performance.now();
      const doc = loadApi(file, { text });
      const loadMs = performance.now() - start;
      const rssLoaded = process.memoryUsage().rss;
      start = performance.now();
      const graph = lowerApi(doc);
      const index = indexGraph(graph);
      const graphMs = performance.now() - start;
      const rssGraph = process.memoryUsage().rss;
      expect(index.graph).toBe(graph);
      // With the size (what `inspect --graph` prints): the size gate reads graphBytes against inputBytes.
      const measured = measureGraph(graph);
      const model = inspectModel(graph, measured);
      start = performance.now();
      // The view the product builds: with the document, so the loss pass runs.
      const legacy = toLegacyIr(graph, { doc });
      const legacyMs = performance.now() - start;
      const rssLegacy = process.memoryUsage().rss;
      expect(legacy.resources.reduce((sum, resource) => sum + resource.operations.length, 0)).toBe(graph.operations.size);
      const unhinted = lowerApi(doc, { readOwnerHints: false });
      const decls = [...graph.types.values()];
      const components = decls.filter((decl) => decl.origin === "component").length;
      const groups = new Set(decls.filter((decl) => decl.sameAs).map((decl) => decl.sameAs)).size;
      const notConsumed = graph.diagnostics.filter((row) => row.code === KEYWORD_NOT_CONSUMED);
      console.log(JSON.stringify({
        id,
        decls: { components, inline: decls.length - components, sameAsGroups: groups },
        operations: operations ?? { kept: graph.operations.size, declared: graph.source.declaredOperations },
        declaredOperations: graph.source.declaredOperations,
        keywordNotConsumed: notConsumed.length,
        keywordNotConsumedAt: notConsumed.slice(0, 40).map((row) => row.pointer),
        ms: { load: Math.round(loadMs), lowerAndIndex: Math.round(graphMs), legacyResolved: Math.round(legacyMs) },
        rssMb: { start: mb(rssStart), loaded: mb(rssLoaded), graph: mb(rssGraph), legacy: mb(rssLegacy) },
        bytes: { input: model.inputBytes, graph: measured.bytes, ratio: Math.round((measured.bytes / model.inputBytes) * 100) / 100 },
        pagination: paginationKinds(graph),
        hints: hintNumbers(graph),
        hintDisagreements: hintDisagreements(graph, unhinted),
        ...(deltas ? { deltas, normalized } : {}),
      }));
    }, 600_000);
  }
});

interface SizeRow {
  readonly id: string;
  readonly input: number;
  readonly graph: number;
  readonly writeMs: number;
  readonly readMs: number;
}

/** The size table: graph.ndjson bytes against input bytes per spec, then the list's total. */
function sizeTable(rows: readonly SizeRow[]): string {
  const ratio = (graph: number, input: number): string => (graph / input).toFixed(2);
  const lines = ["spec | input bytes | graph bytes | ratio | write ms | read ms", "--- | ---: | ---: | ---: | ---: | ---:"];
  for (const row of rows) lines.push(`${row.id} | ${row.input} | ${row.graph} | ${ratio(row.graph, row.input)} | ${row.writeMs} | ${row.readMs}`);
  const input = rows.reduce((sum, row) => sum + row.input, 0);
  const graph = rows.reduce((sum, row) => sum + row.graph, 0);
  lines.push(`total (${rows.length} specs) | ${input} | ${graph} | ${ratio(graph, input)} | | `);
  lines.push(`largest ratio: ${rows.reduce((worst, row) => (row.graph / row.input > worst.graph / worst.input ? row : worst), rows[0]!).id}`);
  return lines.join("\n");
}

describe.runIf(SPECS.length > 0)("graph.ndjson size on the corpus specs", () => {
  const specs = SPECS;
  const rows: SizeRow[] = [];

  for (const [id, file] of specs) {
    it(`${id}: graph.ndjson bytes against input bytes, and the file reads back`, () => {
      const graph = lowerApi(loadApi(file));
      let start = performance.now();
      const lines: string[] = [];
      let bytes = 0;
      for (const line of graphLines(graph)) {
        lines.push(line);
        bytes += Buffer.byteLength(line) + 1;
      }
      const writeMs = Math.round(performance.now() - start);
      start = performance.now();
      const back = readGraph(`${lines.join("\n")}\n`);
      const readMs = Math.round(performance.now() - start);
      expect(graphDigest(back)).toBe(graphDigest(graph));
      rows.push({ id, input: graph.source.inputBytes, graph: bytes, writeMs, readMs });
      if (SIZE_GATE) expect(bytes / graph.source.inputBytes, `${id} graph.ndjson against its input`).toBeLessThanOrEqual(1.5);
    }, 600_000);
  }

  afterAll(() => {
    if (!rows.length) return;
    console.log(sizeTable(rows));
    if (SIZE_GATE) expect(rows.reduce((sum, row) => sum + row.graph, 0)).toBeLessThanOrEqual(100_000_000);
  });
});
