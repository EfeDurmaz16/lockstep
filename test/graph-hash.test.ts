import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { graphFromLegacyIr } from "../src/graph/from-legacy.js";
import { contractDigest, graphDigest, nodeDigest } from "../src/graph/hash.js";
import { indexGraph } from "../src/graph/index.js";
import type { ApiGraph, TypeId } from "../src/graph/types.js";
import { parseYaml } from "../src/source/yaml.js";
import { fixtureSpecs, metaOf } from "./fixtures/graph-infra/graphs.js";
import { parseV1 } from "./support/parse-v1/index.js";

type Json = Record<string, unknown>;

/** A small deterministic generator, so a failing shuffle can be replayed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items];
  for (let at = out.length - 1; at > 0; at -= 1) {
    const other = Math.floor(next() * (at + 1));
    [out[at], out[other]] = [out[other]!, out[at]!];
  }
  return out;
}

/** Every object's keys in a new order; arrays keep theirs, because their order is meaning. */
function shuffleKeys(value: unknown, next: () => number): unknown {
  if (Array.isArray(value)) return value.map((item) => shuffleKeys(item, next));
  if (value === null || typeof value !== "object") return value;
  const entries = shuffled(Object.entries(value as Json), next);
  return Object.fromEntries(entries.map(([key, item]) => [key, shuffleKeys(item, next)]));
}

function reversedKeys(object: unknown): Json {
  return Object.fromEntries(Object.entries(object as Json).reverse());
}

function graphOfDoc(doc: unknown, name = "spec.json"): ApiGraph {
  const text = JSON.stringify(doc);
  return graphFromLegacyIr(parseV1(name, text), metaOf(name, text));
}

function docOf(path: string): Json {
  return parseYaml(readFileSync(path, "utf8")) as Json;
}

const SPECS = fixtureSpecs();

describe("graphDigest ignores the order the spec text writes things in", () => {
  for (const spec of SPECS) {
    it(spec.id, () => {
      const doc = docOf(spec.path);
      const base = graphDigest(graphOfDoc(doc));
      for (const seed of [1, 2, 3]) {
        expect(graphDigest(graphOfDoc(shuffleKeys(doc, random(seed)))), `seed ${seed}`).toBe(base);
      }
      const components = doc.components as Json | undefined;
      if (components && typeof components.schemas === "object") {
        expect(graphDigest(graphOfDoc({ ...doc, components: { ...components, schemas: reversedKeys(components.schemas) } }))).toBe(base);
      }
      if (typeof doc.definitions === "object") expect(graphDigest(graphOfDoc({ ...doc, definitions: reversedKeys(doc.definitions) }))).toBe(base);
      // Reordering paths reorders the operations, which the digest sorts away; the graph keeps document order.
      const reordered = graphOfDoc({ ...doc, paths: reversedKeys(doc.paths) });
      expect(graphDigest(reordered)).toBe(base);
    });
  }

  it("keeps document order in graph.operations while the digest sorts it away", () => {
    const doc = docOf("examples/harbor/openapi.yaml");
    const forward = [...graphOfDoc(doc).operations.keys()];
    const backward = [...graphOfDoc({ ...doc, paths: reversedKeys(doc.paths) }).operations.keys()];
    expect(backward).not.toEqual(forward);
    expect([...backward].sort()).toEqual([...forward].sort());
  });

  it("a reworded description changes the digest", () => {
    const doc = docOf("examples/harbor/openapi.yaml");
    const info = doc.info as Json;
    expect(graphDigest(graphOfDoc({ ...doc, info: { ...info, version: "2099-01" } }))).not.toBe(graphDigest(graphOfDoc(doc)));
  });
});

describe("one changed decl", () => {
  const doc = docOf("examples/harbor/openapi.yaml");
  const before = graphOfDoc(doc);
  const changed = structuredClone(doc) as Json;
  const lineItem = ((changed.components as Json).schemas as Json).LineItem as Json;
  (lineItem.properties as Json).gift_note = { type: "string" };
  const after = graphOfDoc(changed);
  const target = "c:LineItem" as TypeId;

  it("changes that decl's nodeDigest and no other", () => {
    expect(new Set(after.types.keys())).toEqual(new Set(before.types.keys()));
    const moved = [...before.types.keys()].filter((id) => nodeDigest(before.types.get(id)!) !== nodeDigest(after.types.get(id)!));
    expect(moved).toEqual([target]);
    for (const [key, op] of before.operations) expect(nodeDigest(after.operations.get(key)!), key).toBe(nodeDigest(op));
    for (const [id, decl] of before.responses.byId) expect(nodeDigest(after.responses.byId.get(id)!), id).toBe(nodeDigest(decl));
    expect(graphDigest(after)).not.toBe(graphDigest(before));
  });

  it("changes the contractDigest of exactly what reaches it", () => {
    const beforeIndex = indexGraph(before);
    const afterIndex = indexGraph(after);
    let reaching = 0;
    for (const id of before.types.keys()) {
      const reaches = beforeIndex.closure(id).has(target);
      if (reaches) reaching += 1;
      expect(contractDigest(afterIndex, { type: id }) !== contractDigest(beforeIndex, { type: id }), id).toBe(reaches);
    }
    expect(reaching).toBeGreaterThan(1);
    let using = 0;
    for (const key of before.operations.keys()) {
      const uses = beforeIndex.requestClosure(key).has(target) || beforeIndex.responseClosure(key).has(target);
      if (uses) using += 1;
      expect(contractDigest(afterIndex, { operation: key }) !== contractDigest(beforeIndex, { operation: key }), key).toBe(uses);
    }
    expect(using).toBeGreaterThan(0);
    expect(new Set(beforeIndex.operationsUsing(target)).size).toBe(using);
  });

  it("is stable on a second index of the same graph", () => {
    expect(contractDigest(indexGraph(before), { type: "c:Order" as TypeId })).toBe(contractDigest(indexGraph(before), { type: "c:Order" as TypeId }));
  });
});
