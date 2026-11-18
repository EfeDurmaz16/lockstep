import { describe, expect, it } from "vitest";
import { graphFromLegacyIr } from "../src/graph/from-legacy.js";
import { componentOf, indexGraph } from "../src/graph/index.js";
import type { TypeId } from "../src/graph/types.js";
import type { OperationKey } from "../src/match/key.js";
import { metaOf } from "./fixtures/graph-infra/graphs.js";
import { parseV1 } from "./support/parse-v1/index.js";

const SPEC = `openapi: 3.0.3
info: { title: Cycles, version: "1.0" }
paths:
  /nodes:
    get:
      operationId: listNodes
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Node" }
  /a:
    post:
      operationId: createA
      parameters:
        - { name: color, in: query, schema: { $ref: "#/components/schemas/Color" } }
      requestBody:
        content:
          application/json:
            schema: { $ref: "#/components/schemas/A" }
      responses:
        "201":
          description: made
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Leaf" }
  /leaves:
    get:
      operationId: listLeaves
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: array, items: { $ref: "#/components/schemas/Leaf" } }
components:
  schemas:
    Node:
      type: object
      properties:
        children: { type: array, items: { $ref: "#/components/schemas/Node" } }
    A:
      type: object
      properties:
        b: { $ref: "#/components/schemas/B" }
    B:
      type: object
      properties:
        a: { $ref: "#/components/schemas/A" }
        leaf: { $ref: "#/components/schemas/Leaf" }
    Leaf:
      type: object
      properties:
        id: { type: string }
    Color: { type: string, enum: [red, blue] }
    Unused:
      type: object
      properties:
        n: { type: integer }
`;

const id = (text: string): TypeId => text as TypeId;
const key = (text: string): OperationKey => text as OperationKey;

describe("indexGraph", () => {
  const graph = graphFromLegacyIr(parseV1("cycles.yaml", SPEC), metaOf("cycles.yaml", SPEC));
  const index = indexGraph(graph);

  it("finds the cycles once, Tarjan over every decl", () => {
    expect(index.recursive(id("c:Node"))).toBe(true);
    expect(index.recursive(id("c:A"))).toBe(true);
    expect(index.recursive(id("c:B"))).toBe(true);
    expect(index.recursive(id("c:Leaf"))).toBe(false);
    expect(index.recursive(id("c:Unused"))).toBe(false);
    expect(componentOf(index, id("c:A"))).toBe(componentOf(index, id("c:B")));
    expect([...componentOf(index, id("c:A")).members].sort()).toEqual(["c:A", "c:B"]);
  });

  it("closes over a cycle, itself included, and memoizes per component", () => {
    expect([...index.closure(id("c:A"))].sort()).toEqual(["c:A", "c:B", "c:Leaf"]);
    expect(index.closure(id("c:B"))).toBe(index.closure(id("c:A")));
    expect([...index.closure(id("c:Node"))].sort()).toEqual(["c:Node", "i:c:Node/p.children"]);
    expect([...index.closure(id("c:Leaf"))]).toEqual(["c:Leaf"]);
  });

  it("splits an operation's closure into request and response", () => {
    // The v1 IR inlines a ref to a non-object component, so the Color param is an inline enum.
    expect([...index.requestClosure(key("POST /a"))].sort()).toEqual(["c:A", "c:B", "c:Leaf", "i:POST /a/param.query.color"]);
    expect([...index.responseClosure(key("POST /a"))]).toEqual(["c:Leaf"]);
    expect([...index.responseClosure(key("GET /leaves"))].sort()).toEqual(["c:Leaf", "i:GET /leaves/res.200"]);
  });

  it("answers which operations use a decl and where it is used", () => {
    expect(index.operationsUsing(id("c:Leaf"))).toEqual(["POST /a", "GET /leaves"]);
    expect(index.operationsUsing(id("c:B"))).toEqual(["POST /a"]);
    expect(index.operationsUsing(id("c:Unused"))).toEqual([]);
    const sites = index.usesOf(id("c:Leaf"));
    expect(sites).toContainEqual(expect.objectContaining({ component: "c:B", location: "type" }));
    expect(sites).toContainEqual(expect.objectContaining({ operation: "POST /a", location: "response" }));
    expect(sites).toContainEqual(expect.objectContaining({ component: "i:GET /leaves/res.200", location: "type" }));
    expect(index.usesOf(id("i:POST /a/param.query.color"))).toEqual([
      expect.objectContaining({ operation: "POST /a", location: "param" }),
    ]);
    expect(index.usesOf(id("c:Unused"))).toEqual([]);
  });

  it("looks operations up by key and by operation id, and resolves uses", () => {
    expect(index.op(key("GET /nodes")).operationId?.value).toBe("listNodes");
    expect(index.byOperationId("createA")?.key).toBe("POST /a");
    expect(index.byOperationId("nope")).toBeUndefined();
    const body = index.op(key("POST /a")).body!.media[0]!.type!;
    expect(index.resolve(body).decl?.id).toBe("c:A");
    const color = index.op(key("POST /a")).params[0]!.type;
    expect(index.resolve(color).decl?.shape).toMatchObject({ kind: "enum", values: ["red", "blue"] });
    expect(index.type(id("c:Leaf")).origin).toBe("component");
    expect(index.response(index.op(key("POST /a")).success!.response).content).toHaveLength(1);
  });

  it("throws on an unknown key", () => {
    expect(() => index.op(key("GET /nope"))).toThrow(/unknown operation GET \/nope/);
    expect(() => index.type(id("c:Nope"))).toThrow(/unknown type c:Nope/);
    expect(() => index.response("i:nope#200" as never)).toThrow(/unknown response/);
    expect(() => index.closure(id("c:Nope"))).toThrow(/unknown type/);
    expect(() => index.recursive(id("c:Nope"))).toThrow(/unknown type/);
    expect(() => index.operationsUsing(id("c:Nope"))).toThrow(/unknown type/);
    expect(() => index.requestClosure(key("GET /nope"))).toThrow(/unknown operation/);
  });

  it("walks a long chain without deepening the call stack", () => {
    const depth = 20_000;
    const schemas = Object.fromEntries(Array.from({ length: depth }, (_, at) => [
      `T${at}`,
      at + 1 < depth ? { type: "object", properties: { next: { $ref: `#/components/schemas/T${at + 1}` } } } : { type: "object", properties: { end: { type: "string" } } },
    ]));
    const types = new Map(Object.keys(schemas).map((name, at) => [`c:${name}` as TypeId, {
      id: `c:${name}` as TypeId,
      origin: "component" as const,
      hint: { authored: name, words: [name] },
      shape: at + 1 < depth
        ? { kind: "object" as const, fields: [{ wire: "next", type: { id: `c:T${at + 1}` as TypeId, nullable: false, origin: "#" as const }, required: false, access: "readWrite" as const, pointer: "#" as const }], extra: "closed" as const }
        : { kind: "object" as const, fields: [], extra: "closed" as const },
      nullable: false,
      pointer: "#" as const,
      structural: "sha256:0" as const,
    }]));
    const chain = indexGraph({ ...graph, types, operations: new Map(), responses: { byId: new Map() } });
    expect(chain.closure(id("c:T0")).size).toBe(depth);
    expect(chain.recursive(id("c:T0"))).toBe(false);
  });
});
