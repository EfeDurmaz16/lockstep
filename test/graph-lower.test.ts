// lowerApi on the mini specs under test/fixtures/graph (design-pr3 6.2, G2): what the graph carries that
// v1 could not, where component refs stay refs, and that inline ids do not move when the document does.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toLegacyIr } from "../src/graph/legacy.js";
import { lowerApi, successUse } from "../src/graph/lower.js";
import { resolveUse } from "../src/graph/resolve.js";
import type { ApiGraph, ErrorTypeId, Field, OperationNode, Shape, TypeDecl, TypeId, Use } from "../src/graph/types.js";
import { loadApi } from "../src/source/load.js";
import { parseYaml, stringifyYaml } from "../src/source/yaml.js";

const DIR = "test/fixtures/graph";

function lower(name: string, text?: string): ApiGraph {
  const file = join(DIR, name);
  return lowerApi(loadApi(file, text === undefined ? {} : { text }), { strictKeywords: true });
}

function decl(graph: ApiGraph, id: string): TypeDecl {
  const found = graph.types.get(id as TypeId);
  if (!found) throw new Error(`no decl ${id}`);
  return found;
}

function op(graph: ApiGraph, operationId: string): OperationNode {
  const found = [...graph.operations.values()].find((node) => node.operationId?.value === operationId);
  if (!found) throw new Error(`no operation ${operationId}`);
  return found;
}

function fieldOf(shape: Shape, wire: string): Field {
  if (shape.kind !== "object") throw new Error(`not an object: ${shape.kind}`);
  const field = shape.fields.find((entry) => entry.wire === wire);
  if (!field) throw new Error(`no field ${wire}`);
  return field;
}

function resolvedShape(graph: ApiGraph, use: Use): Shape | undefined {
  return resolveUse((id) => graph.types.get(id), use).decl?.shape;
}

describe("lowerApi on the mini specs", () => {
  it("every mini spec lowers with strict keywords", () => {
    const names = readdirSync(DIR).filter((name) => name.endsWith(".yaml"));
    expect(names.length).toBeGreaterThanOrEqual(5);
    for (const name of names) expect(() => lower(name), name).not.toThrow();
  });

  it("a components/responses ref gives a typed success and an error case", () => {
    const graph = lower("response-ref.yaml");
    const node = op(graph, "getWidget");
    expect(node.success).toMatchObject({ status: 200, response: "c:WidgetResponse", media: "json", empty: false });
    expect(successUse(graph.responses.byId, graph.source.dialect, node.success)).toMatchObject({ id: "c:Widget" });
    expect(node.errors).toEqual([{ status: 404, response: "c:NotFound", errorType: "err:c:Error" }]);
    expect(graph.responses.byId.get(node.errors[0]!.response)?.content[0]?.type).toMatchObject({ id: "c:Error" });
    // The error body is one error type, with its message field found.
    expect(graph.errorTypes.get("err:c:Error" as ErrorTypeId)).toMatchObject({ body: { id: "c:Error" }, message: { value: ["message"] } });
    // The legacy view types both: v1 read a ref'd response as body-less.
    const legacy = toLegacyIr(graph);
    const legacyOp = legacy.resources.flatMap((resource) => resource.operations).find((entry) => entry.id === "getWidget")!;
    expect(legacyOp.success).toMatchObject({ kind: "object", name: "Widget" });
    expect(legacyOp.errorBodies?.["404"]).toMatchObject({ kind: "object", name: "Error" });
    expect(legacyOp.successEmpty).toBeUndefined();
  });

  it("billing and shipping are both refs to c:Address, and a nullable ref keeps its nullable", () => {
    const graph = lower("addresses.yaml");
    const order = decl(graph, "c:Order");
    expect(fieldOf(order.shape, "billing").type).toMatchObject({ id: "c:Address", nullable: false });
    expect(fieldOf(order.shape, "shipping").type).toMatchObject({ id: "c:Address", nullable: false });
    expect(fieldOf(order.shape, "previous_shipping").type).toMatchObject({ id: "c:Address", nullable: true });
    expect([...graph.types.values()].filter((entry) => entry.shape.kind === "object" && entry.shape.fields.some((field) => field.wire === "line1"))).toHaveLength(1);
  });

  it("carries int64, maxLength, readOnly, map values, a tuple, an open enum and requiredOneOf", () => {
    const graph = lower("facts.yaml");
    const thing = decl(graph, "c:Thing");
    const id = fieldOf(thing.shape, "id");
    expect(id.access).toBe("readOnly");
    expect(id.type).toMatchObject({ scalar: { kind: "string", constraints: { maxLength: 36 } } });
    expect(fieldOf(thing.shape, "count").type).toMatchObject({ scalar: { kind: "integer", format: "int64", constraints: { minimum: 0 } } });
    expect(resolvedShape(graph, fieldOf(thing.shape, "labels").type)).toMatchObject({ kind: "map", values: { scalar: { kind: "string" } } });
    expect(resolvedShape(graph, fieldOf(thing.shape, "point").type)).toMatchObject({ kind: "tuple", prefix: [{ scalar: { kind: "number" } }, { scalar: { kind: "number" } }] });
    expect(resolvedShape(graph, fieldOf(thing.shape, "status").type)).toMatchObject({ kind: "enum", base: "string", values: ["active", "paused"], open: true });
    expect(thing.shape).toMatchObject({ kind: "object", requiredOneOf: [["email"], ["phone"]] });
    expect(fieldOf(thing.shape, "id").required).toBe(true);
  });

  it("carries a number's written format, a string enum's format, required names with no property and an object's discriminator", () => {
    const graph = lower("formats.yaml");
    const pet = decl(graph, "c:Pet").shape;
    expect(resolvedShape(graph, fieldOf(pet, "weight").type)).toBeUndefined();
    expect(fieldOf(pet, "weight").type).toMatchObject({ scalar: { kind: "number", format: "int32" } });
    expect(resolvedShape(graph, fieldOf(pet, "born").type)).toMatchObject({ kind: "enum", base: "string", format: "date-time" });
    expect(pet).toMatchObject({ kind: "object", requiredUndeclared: ["legacy_id"], discriminator: { property: "kind", mapping: { dog: "c:Dog" } } });
    // The legacy view prints them as v1 did: the format on the number and the enum, the name in required, the discriminator on the object.
    const legacy = toLegacyIr(graph).schemas.Pet!;
    expect(legacy).toMatchObject({ kind: "object", discriminator: { property: "kind", mapping: { dog: "Dog" } } });
    if (legacy.kind !== "object") throw new Error("Pet is not an object");
    expect(legacy.required).toContain("legacy_id");
    expect(legacy.properties.weight).toMatchObject({ kind: "number", format: "int32" });
    expect(legacy.properties.born).toMatchObject({ kind: "string", format: "date-time" });
    expect(graph.diagnostics.filter((row) => row.code === "lockstep.keywordNotConsumed")).toEqual([]);
    // By reference, the object keeps its discriminator and its required names too.
    const byReference = toLegacyIr(graph, { mode: "by-reference" }).schemas.Pet!;
    expect(byReference).toMatchObject({ kind: "object", discriminator: { property: "kind", mapping: { dog: "Dog" } } });
    if (byReference.kind !== "object") throw new Error("Pet is not an object");
    expect(byReference.required).toContain("legacy_id");
  });

  it("puts a discriminator written beside merging allOf members on the merged object", () => {
    const graph = lower("formats.yaml");
    const animal = decl(graph, "c:Animal").shape;
    expect(animal).toMatchObject({ kind: "object", discriminator: { property: "kind", mapping: { cat: "c:Cat" } } });
    expect(animal.kind === "object" ? animal.fields.map((field) => field.wire) : []).toEqual(["name", "kind"]);
    expect(toLegacyIr(graph).schemas.Animal).toMatchObject({ kind: "object", discriminator: { property: "kind", mapping: { cat: "Cat" } } });
    // A subtype that extends the base does not inherit the base's discriminator (v1 read it from the holder only).
    expect(decl(graph, "c:Cat").shape).not.toHaveProperty("discriminator");
  });

  it("merges allOf members into one object, keeps the last of two conflicting types and says so", () => {
    const graph = lower("allof.yaml");
    const dog = decl(graph, "c:Dog");
    expect(dog.shape.kind).toBe("object");
    expect(dog.shape.kind === "object" && dog.shape.fields.map((field) => [field.wire, field.required])).toEqual([["name", true], ["age", false], ["breed", true]]);
    expect(fieldOf(dog.shape, "age").type).toMatchObject({ scalar: { kind: "string" } });
    expect(graph.diagnostics.some((row) => row.code === "schema.allOfConflict" && row.message.includes("age"))).toBe(true);
    // A ref to nothing is an unknown scalar and a diagnostic, never a decl.
    expect(fieldOf(decl(graph, "c:Owner").shape, "pet").type).toMatchObject({ scalar: { kind: "unknown" } });
    expect(graph.diagnostics.some((row) => row.code === "ref.unresolved")).toBe(true);
  });

  it("gives one decl per component on the Stripe-shaped expandable fixture", () => {
    const graph = lowerApi(loadApi("test/fixtures/expandable.yaml"), { strictKeywords: true });
    const components = [...graph.types.values()].filter((entry) => entry.origin === "component").map((entry) => entry.id);
    expect(components).toEqual(["c:Customer", "c:Card"]);
    // The two expandable fields are unions of a string and a ref, not copies of the other component.
    const inline = [...graph.types.values()].filter((entry) => entry.origin === "inline");
    expect(inline.map((entry) => entry.shape.kind).sort()).toEqual(["union", "union"]);
    const customer = decl(graph, "c:Customer");
    const source = resolvedShape(graph, fieldOf(customer.shape, "default_source").type);
    expect(source).toMatchObject({ kind: "union", variants: [{ scalar: { kind: "string" } }, { id: "c:Card" }] });
  });

  it("keeps inline ids when an operation is added before them or the paths are reordered", () => {
    const text = readFileSync(join(DIR, "inline-ids.yaml"), "utf8");
    const base = lower("inline-ids.yaml", text);
    const doc = parseYaml(text) as { paths: Record<string, unknown> };
    const added = stringifyYaml({ ...doc, paths: { "/archive": { post: { operationId: "archive", requestBody: { content: { "application/json": { schema: { type: "object", properties: { text: { type: "string" } } } } } }, responses: { "204": { description: "Done" } } } }, ...doc.paths } });
    const reordered = stringifyYaml({ ...doc, paths: Object.fromEntries(Object.entries(doc.paths).reverse()) });
    const owned = (graph: ApiGraph): Map<string, string> => new Map([...graph.types.values()]
      .filter((entry) => entry.origin === "inline" && !entry.id.includes("/archive"))
      .map((entry) => [entry.id, entry.structural]));
    const ids = owned(base);
    expect([...ids.keys()]).toContain("i:POST /notes/body");
    expect([...ids.keys()]).toContain("i:POST /notes/body/p.tags/items");
    expect(owned(lower("inline-ids.yaml", added))).toEqual(ids);
    expect(owned(lower("inline-ids.yaml", reordered))).toEqual(ids);
    // The two same-shaped success bodies are linked, never merged: the smallest id represents the group.
    expect(decl(base, "i:POST /notes/res.200").sameAs).toBe("i:GET /notes/{id}/res.200");
    expect(decl(base, "i:GET /notes/{id}/res.200").sameAs).toBeUndefined();
  });
});
