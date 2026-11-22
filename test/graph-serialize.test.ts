import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { graphFromLegacyIr, legacyFileMeta } from "../src/graph/from-legacy.js";
import { graphDigest, nodeDigest } from "../src/graph/hash.js";
import { lowerApi } from "../src/graph/lower.js";
import { GRAPH_FILE, graphLines, readGraph, writeGraph } from "../src/graph/serialize.js";
import { GRAPH_FORMAT, type ApiGraph, type TypeId } from "../src/graph/types.js";
import type { ApiIR } from "../src/ir.js";
import { loadApi } from "../src/source/load.js";
import { fixtureSpecs, graphqlGraph, legacyGraph, LINEAR } from "./fixtures/graph-infra/graphs.js";

function fileOf(graph: ApiGraph): { text: string; digest: string } {
  const chunks: string[] = [];
  const digest = writeGraph(graph, { write: (line) => chunks.push(line) });
  return { text: chunks.join(""), digest };
}

const HARBOR_IR = "test/fixtures/graph-infra/harbor-ir.v1.json";

describe("the graph file", () => {
  const { graph } = legacyGraph("examples/harbor/openapi.yaml");

  it("round trips with an equal digest, one record per line, maps restored", () => {
    const { text, digest } = fileOf(graph);
    expect(digest).toBe(graphDigest(graph));
    const lines = text.split("\n");
    expect(lines.pop()).toBe("");
    expect(JSON.parse(lines[0]!)).toMatchObject({ format: GRAPH_FORMAT });
    expect(lines[0]!.startsWith(`{"format":"${GRAPH_FORMAT}"`)).toBe(true);
    const end = JSON.parse(lines.at(-1)!) as { k: string; digest: string; records: number };
    expect(end).toMatchObject({ k: "end", digest, records: lines.length - 2 });
    const kinds = lines.slice(1, -1).map((line) => (JSON.parse(line) as { k: string }).k);
    expect(kinds.filter((kind) => kind === "type")).toHaveLength(graph.types.size);
    expect(kinds.filter((kind) => kind === "op")).toHaveLength(graph.operations.size);
    expect(kinds.filter((kind) => kind === "auth" || kind === "events")).toEqual(["auth", "events"]);
    expect([...graphLines(graph)]).toEqual(lines);

    const back = readGraph(text);
    expect(graphDigest(back)).toBe(digest);
    expect([...back.operations.keys()]).toEqual([...graph.operations.keys()]);
    expect([...back.types.keys()]).toEqual([...graph.types.keys()]);
    expect(back.auth.schemes).toBeInstanceOf(Map);
    expect([...back.auth.schemes.keys()]).toEqual([...graph.auth.schemes.keys()]);
    expect(back.source).toEqual(graph.source);
    expect(back.diagnostics).toEqual(graph.diagnostics);
    // Writing what was read gives the same bytes.
    expect(fileOf(back).text).toBe(text);
  });

  it("round trips every fixture spec and the GraphQL graph", () => {
    const graphs = [...fixtureSpecs().map((spec) => legacyGraph(spec.path).graph), graphqlGraph(LINEAR).graph];
    for (const each of graphs) {
      const { text, digest } = fileOf(each);
      expect(graphDigest(readGraph(text)), each.api.title).toBe(digest);
    }
  });

  it("round trips an object discriminator, required names with no property and written formats from the lowerer", () => {
    const lowered = lowerApi(loadApi("test/fixtures/graph/formats.yaml"));
    const { text, digest } = fileOf(lowered);
    const back = readGraph(text);
    expect(graphDigest(back)).toBe(digest);
    const pet = back.types.get("c:Pet" as TypeId)!;
    expect(pet.shape).toEqual(lowered.types.get("c:Pet" as TypeId)!.shape);
    expect(pet.shape).toMatchObject({ kind: "object", requiredUndeclared: ["legacy_id"], discriminator: { property: "kind", mapping: { dog: "c:Dog" } } });
    expect(nodeDigest(pet)).toBe(nodeDigest(lowered.types.get("c:Pet" as TypeId)!));
    expect(back.types.get("c:Animal" as TypeId)!.shape).toMatchObject({ discriminator: { mapping: { cat: "c:Cat" } } });
    expect(fileOf(back).text).toBe(text);
  });

  it("refuses a truncated file", () => {
    const lines = fileOf(graph).text.split("\n").filter(Boolean);
    expect(() => readGraph(`${lines.slice(0, -1).join("\n")}\n`)).toThrow(/truncated: it has no end record/);
    const withoutRecord = [...lines.slice(0, 3), ...lines.slice(4)];
    expect(() => readGraph(`${withoutRecord.join("\n")}\n`)).toThrow(/holds \d+ records and its end record says \d+/);
  });

  it("refuses a file edited after it was written, even outside the digest", () => {
    const text = fileOf(graph).text;
    const edited = text.replace(`"title":"${graph.api.title}"`, `"title":"${graph.api.title} edited"`);
    expect(edited).not.toBe(text);
    expect(() => readGraph(edited)).toThrow(/changed after it was written/);
    const lines = text.split("\n").filter(Boolean);
    const end = JSON.parse(lines.at(-1)!) as Record<string, unknown>;
    // An edited record with its byte hash rewritten to match is still caught by the semantic digest.
    const records = lines.slice(0, -1).map((line) => line.replace('"required":true', '"required":false'));
    expect(records.join("\n")).not.toBe(lines.slice(0, -1).join("\n"));
    const rehashed = `sha256:${createHash("sha256").update(records.map((line) => `${line}\n`).join("")).digest("hex")}`;
    expect(() => readGraph(`${[...records, JSON.stringify({ ...end, lines: rehashed })].join("\n")}\n`)).toThrow(/digest mismatch/);
    expect(() => readGraph(`${[...lines.slice(0, -1), JSON.stringify({ ...end, lines: undefined })].join("\n")}\n`)).toThrow(/changed after it was written/);
  });

  it("refuses an unknown format and names the format it found", () => {
    expect(() => readGraph('{"format":"lockstep.graph/9","api":{}}\n')).toThrow(/found format "lockstep\.graph\/9"/);
    expect(() => readGraph(JSON.stringify({ format: "lockstep.graph/1", pretty: true }, null, 2))).toThrow(/found format "lockstep\.graph\/1"/);
    expect(() => readGraph('{"openapi":"3.1.0","paths":{}}')).toThrow(/found a JSON object with keys openapi, paths/);
    expect(() => readGraph("openapi: 3.1.0\n")).toThrow(/neither JSON lines nor one JSON document/);
    expect(() => readGraph("[1,2]")).toThrow(/found a JSON array/);
    expect(() => readGraph(`{"format":"${GRAPH_FORMAT}"}\n{"k":"nope","v":{}}\n`)).toThrow(/unknown record kind "nope"/);
  });

  it(`accepts a v1 ir.json from the Harbor kit at the PR 1 head, migrated through graphFromLegacyIr`, () => {
    const text = readFileSync(HARBOR_IR, "utf8");
    const api = JSON.parse(text) as ApiIR;
    const migrated = readGraph(text);
    expect(migrated.operations.size).toBe(api.resources.flatMap((resource) => resource.operations).length);
    expect(migrated.operations.size).toBe(12);
    expect(migrated.types.get("c:Customer" as never)?.origin).toBe("component");
    expect(migrated.source.files).toEqual([expect.objectContaining({ uri: "ir.json", role: "entry", bytes: Buffer.byteLength(text) })]);
    expect(graphDigest(migrated)).toBe(graphDigest(graphFromLegacyIr(api, legacyFileMeta(api, text))));
    // The migrated graph is as good as one built from the spec: written and read back, it is equal.
    const { text: file, digest } = fileOf(migrated);
    expect(graphDigest(readGraph(file))).toBe(digest);
    // The same API parsed today gives the same operations under the same keys.
    expect([...migrated.operations.keys()]).toEqual([...legacyGraph("examples/harbor/openapi.yaml").graph.operations.keys()]);
  });

  it(`names its file ${GRAPH_FILE}`, () => {
    expect(GRAPH_FILE).toBe("graph.ndjson");
  });
});
