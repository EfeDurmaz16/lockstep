import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { graphFromLegacyIr, legacyFileMeta } from "../src/graph/from-legacy.js";
import { graphDigest, nodeDigest } from "../src/graph/hash.js";
import { lowerApi } from "../src/graph/lower.js";
import { GRAPH_FILE, graphLines, readGraph, writeGraph } from "../src/graph/serialize.js";
import { GRAPH_FORMAT, type ApiGraph, type Field, type TypeDecl, type TypeId } from "../src/graph/types.js";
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

// The compact spelling (design-pr3 3.5, 7.2 AR-14): what the reader can work out again is left out of the
// file, and readGraph puts it back. Every node must come back equal, key order included, and the file
// written from what was read must be the same bytes.

/** A graph as plain JSON in its own key order: Maps as entry lists, so a key order difference shows. */
function exact(graph: ApiGraph): string {
  return JSON.stringify({
    ...graph,
    types: [...graph.types],
    operations: [...graph.operations],
    responses: [...graph.responses.byId],
    errorTypes: [...graph.errorTypes],
    auth: { ...graph.auth, schemes: [...graph.auth.schemes] },
  });
}

function roundTrip(graph: ApiGraph, label: string): { text: string; back: ApiGraph } {
  const { text, digest } = fileOf(graph);
  const back = readGraph(text);
  expect(digest, label).toBe(graphDigest(graph));
  expect(graphDigest(back), label).toBe(digest);
  expect(back, label).toEqual(graph);
  expect(fileOf(back).text, label).toBe(text);
  return { text, back };
}

/** Three operations; /b and /c answer with /a's response through a `$ref` into paths, so the lowerer builds the shapes three times. */
const REPEATS = `openapi: 3.0.3
info: { title: Repeats, version: "1" }
paths:
  /a:
    get:
      operationId: getA
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  name: { type: string, description: The name. }
                  tags:
                    type: array
                    items:
                      type: object
                      properties:
                        label: { type: string }
  /b:
    get:
      operationId: getB
      responses:
        "200": { $ref: "#/paths/~1a/get/responses/200" }
  /c:
    get:
      operationId: getC
      responses:
        "200": { $ref: "#/paths/~1a/get/responses/200" }
components:
  schemas:
    Tag:
      type: object
      description: A tag.
      properties:
        label: { type: string }
`;

function withDecl(graph: ApiGraph, id: string, change: (decl: TypeDecl) => TypeDecl): ApiGraph {
  const types = new Map(graph.types);
  types.set(id as TypeId, change(graph.types.get(id as TypeId)!));
  return { ...graph, types };
}

function firstField(decl: TypeDecl): Field {
  if (decl.shape.kind !== "object") throw new Error(`${decl.id} is not an object`);
  return decl.shape.fields[0]!;
}

function withFirstField(decl: TypeDecl, field: Field): TypeDecl {
  if (decl.shape.kind !== "object") throw new Error(`${decl.id} is not an object`);
  return { ...decl, shape: { ...decl.shape, fields: [field, ...decl.shape.fields.slice(1)] } };
}

describe("the compact graph file", () => {
  it("gives back every lowered fixture spec equal, key order included, with the same digest", () => {
    let checked = 0;
    for (const spec of fixtureSpecs()) {
      const graph = lowerApi(loadApi(spec.path));
      const { back } = roundTrip(graph, spec.id);
      expect(exact(back), spec.id).toBe(exact(graph));
      checked += 1;
    }
    expect(checked).toBeGreaterThan(40);
  });

  it("gives back every legacy-built fixture graph and the GraphQL graph equal", () => {
    for (const spec of fixtureSpecs()) roundTrip(legacyGraph(spec.path).graph, spec.id);
    roundTrip(graphqlGraph(LINEAR).graph, "linear");
  });

  it("leaves out what it can work out again and restores it on read", () => {
    const graph = lowerApi(loadApi("examples/harbor/openapi.yaml"));
    const { text, back } = roundTrip(graph, "harbor");
    // Derived fields are not in the file at all; the reader recomputes them.
    expect(text).not.toContain('"structural"');
    expect(text).not.toContain('"sameAs"');
    expect([...back.types.values()].every((decl) => decl.structural.startsWith("sha256:"))).toBe(true);
    // A component's pointer comes from its id, a field's from its parent and wire name.
    const customer = back.types.get("c:Customer" as TypeId)!;
    expect(customer.pointer).toBe("#/components/schemas/Customer");
    expect(text).not.toContain('"pointer":"#/components/schemas/Customer"');
    expect(firstField(customer).pointer).toBe(`#/components/schemas/Customer/properties/${firstField(customer).wire}`);
    // Defaults are left out: no readWrite access and no false nullable is written.
    expect(text).not.toContain('"access":"readWrite"');
    expect(text).not.toContain('"nullable":false');
  });

  it("writes a shape the lowerer built again for another use once, and points the copies at it", () => {
    const graph = lowerApi(loadApi("repeats.yaml", { text: REPEATS }));
    const { text, back } = roundTrip(graph, "repeats");
    expect(exact(back)).toBe(exact(graph));
    const records = text.split("\n").filter(Boolean).slice(1, -1).map((line) => JSON.parse(line) as { k: string; v: Record<string, unknown> });
    const likes = records.filter((record) => "like" in record.v);
    // The /b and /c copies of the item shape, and /c's copy of the response, repeat an earlier record.
    expect(likes.map((record) => record.v.id)).toEqual(expect.arrayContaining(["i:GET /b/res.200/p.tags/items", "i:GET /c/res.200/p.tags/items", "i:GET /c#200"]));
    const items = graph.types.get("i:GET /c/res.200/p.tags/items" as TypeId)!;
    expect(items.pointer).toBe("#/paths/~1a/get/responses/200/content/application~1json/schema/properties/tags/items");
    // A pointer the record's own place does not predict is written relative to that prediction.
    const root = records.find((record) => record.v.id === "i:GET /b/res.200")!;
    expect(root.v.pointer).toBe("7/~1a/get/responses/200/content/application~1json/schema");
    expect(back.types.get("i:GET /b/res.200" as TypeId)!.pointer).toBe("#/paths/~1a/get/responses/200/content/application~1json/schema");
  });

  it("keeps a node whose keys the rules would restore but which it does not have, and a key order of its own", () => {
    const graph = lowerApi(loadApi("repeats.yaml", { text: REPEATS }));
    const id = "c:Tag";
    const field = firstField(graph.types.get(id as TypeId)!);
    // No access although every field has one, and the pointer first.
    const { access: _access, pointer, ...rest } = field;
    const odd = { pointer, ...rest } as unknown as Field;
    const changed = withDecl(graph, id, (decl) => ({ ...withFirstField(decl, odd), "x-note": { kept: true } } as unknown as TypeDecl));
    const { text, back } = roundTrip(changed, "absent");
    expect(exact(back)).toBe(exact(changed));
    const read = firstField(back.types.get(id as TypeId)!);
    expect(Object.keys(read)).toEqual(Object.keys(odd));
    expect("access" in read).toBe(false);
    expect(text).toContain('"-":["access"]');
    expect((back.types.get(id as TypeId) as unknown as Record<string, unknown>)["x-note"]).toEqual({ kept: true });
  });

  it("writes a value its rule does not predict, and refuses a node that uses a reserved key", () => {
    const graph = lowerApi(loadApi("repeats.yaml", { text: REPEATS }));
    const moved = withDecl(graph, "c:Tag", (decl) => ({ ...decl, pointer: "#/x-elsewhere/Tag" as TypeDecl["pointer"], structural: "sha256:written" as TypeDecl["structural"] }));
    const { back } = roundTrip(moved, "unpredicted");
    expect(back.types.get("c:Tag" as TypeId)!.pointer).toBe("#/x-elsewhere/Tag");
    expect(back.types.get("c:Tag" as TypeId)!.structural).toBe("sha256:written");
    const reserved = withDecl(graph, "c:Tag", (decl) => ({ ...decl, "-": ["nullable"] } as unknown as TypeDecl));
    expect(() => fileOf(reserved)).toThrow(/reserves/);
  });
});

// Opt-in: LOCKSTEP_CORPUS_SPECS names a JSON file mapping spec ids to spec paths (the 15-spec smoke,
// the four large specs, the pinned 53).
const CORPUS = process.env.LOCKSTEP_CORPUS_SPECS;

describe.runIf(Boolean(CORPUS))("the compact graph file on the corpus specs", () => {
  const specs = CORPUS ? Object.entries(JSON.parse(readFileSync(CORPUS, "utf8")) as Record<string, string>) : [];
  for (const [id, file] of specs) {
    it(`${id}: gives back the lowered graph equal, key order included`, () => {
      const graph = lowerApi(loadApi(file));
      const { back } = roundTrip(graph, id);
      expect(exact(back)).toBe(exact(graph));
    }, 600_000);
  }
});
