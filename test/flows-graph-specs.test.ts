import { describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { buildFlowGraph } from "../src/flows/graph.js";
import type { FlowGraph } from "../src/flows/types.js";
import { PINS, STRIPE, pinned } from "./support/pinned-specs.js";

/**
 * buildFlowGraph on the regrade specs: it returns, inside the time limit, a graph whose every
 * edge and resource names operations of the contract. Counts are not pinned here: they move with
 * the graph's kind and pagination facts, and the fixtures in flows-graph.test.ts hold the rules.
 *
 * The pins and the cache rule are those of test/support/pinned-specs.ts.
 */
const LIMIT_MS = 5_000;
const ALL = [...PINS, STRIPE];

/** Every way a graph can name something the contract does not have, or say one thing twice. */
function faults(graph: FlowGraph, keys: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const edge of graph.edges) {
    if (!keys.has(edge.from) || !keys.has(edge.to)) out.push(`edge names an unknown operation: ${edge.from} -> ${edge.to}`);
    if (edge.from === edge.to) out.push(`edge joins ${edge.from} to itself`);
    const id = `${edge.from}|${edge.to}|${edge.input.in}|${edge.input.name}`;
    if (seen.has(id)) out.push(`edge given twice: ${id}`);
    seen.add(id);
  }
  const names = new Set<string>();
  for (const resource of graph.resources) {
    if (names.has(resource.name)) out.push(`resource name given twice: ${resource.name}`);
    names.add(resource.name);
    const roles = [resource.list, resource.create, resource.get, resource.update, resource.remove].filter((key): key is string => key !== undefined);
    if (!roles.length) out.push(`resource ${resource.name} has no operation`);
    for (const key of roles) if (!keys.has(key)) out.push(`resource ${resource.name} names an unknown operation: ${key}`);
  }
  for (const resource of graph.resources) if (resource.parent !== undefined && !names.has(resource.parent)) out.push(`resource ${resource.name} names an unknown parent: ${resource.parent}`);
  for (const entry of graph.unfed) {
    if (!keys.has(entry.operationKey)) out.push(`unfed names an unknown operation: ${entry.operationKey}`);
    if (!entry.inputs.length) out.push(`unfed entry with no input: ${entry.operationKey}`);
  }
  return out;
}

describe("buildFlowGraph on the regrade specs", () => {
  it.each(ALL.map((pin) => [pin.name, pin] as const))(`%s: a sound graph in under ${LIMIT_MS / 1000} s`, async (_name, pin) => {
    const contract = openContract(await pinned(pin));
    const started = performance.now();
    const graph = buildFlowGraph(contract);
    const ms = performance.now() - started;
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(faults(graph, new Set(contract.keys()))).toEqual([]);
    expect(graph.resources.length).toBeGreaterThan(0);
    expect(graph.edges.some((edge) => edge.evidence === "path-hierarchy")).toBe(true);
    // Pure: the same contract gives the same graph.
    expect(buildFlowGraph(contract)).toEqual(graph);
    if (process.env.FLOW_GRAPH_REPORT) {
      const by: Record<string, number> = {};
      for (const edge of graph.edges) by[edge.evidence] = (by[edge.evidence] ?? 0) + 1;
      console.log(`${pin.name}: ${contract.keys().length} operations, ${graph.resources.length} resources (${graph.resources.filter((entry) => entry.idDeclared).length} with a declared id), ${graph.edges.length} edges ${JSON.stringify(by)}, unfed ${graph.unfed.length} operations / ${graph.unfed.reduce((count, entry) => count + entry.inputs.length, 0)} inputs, ${Math.round(ms)} ms`);
    }
  }, 120_000);
});
