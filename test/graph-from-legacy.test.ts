import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { graphFromLegacyIr } from "../src/graph/from-legacy.js";
import { operationUses, shapeUses } from "../src/graph/index.js";
import { isTypeRef, type ApiGraph, type TypeRef, type Use } from "../src/graph/types.js";
import { operationsOf, type ApiIR, type Schema } from "../src/ir.js";
import { surfaceOperationKeys } from "../src/surface/manifest.js";
import { fixtureSpecs, graphqlGraph, legacyGraph, LINEAR, metaOf } from "./fixtures/graph-infra/graphs.js";
import { parseV1 } from "./support/parse-v1/index.js";

/** Every legacy schema node reachable from the IR's roots. */
function legacyNodes(ir: ApiIR): Schema[] {
  const out: Schema[] = [];
  const walk = (node: Schema | undefined): void => {
    if (!node) return;
    out.push(node);
    if (node.kind === "array") walk(node.items);
    if (node.kind === "object") Object.values(node.properties).forEach(walk);
    if (node.kind === "union") node.variants.forEach(walk);
  };
  Object.values(ir.schemas).forEach(walk);
  for (const op of operationsOf(ir)) {
    walk(op.body);
    walk(op.success);
    walk(op.streamEvent);
    Object.values(op.errorBodies ?? {}).forEach(walk);
    for (const param of [...op.pathParams, ...op.queryParams, ...op.headerParams, ...op.cookieParams]) walk(param.schema);
  }
  for (const event of ir.webhooks?.events ?? []) walk(event.body);
  return out;
}

/** Every use the graph holds. */
function graphUses(graph: ApiGraph): Use[] {
  const out: Use[] = [];
  for (const decl of graph.types.values()) out.push(...shapeUses(decl.shape));
  for (const op of graph.operations.values()) out.push(...operationUses(op, graph.responses).map((entry) => entry.use));
  for (const decl of graph.responses.byId.values()) for (const media of decl.content) if (media.type) out.push(media.type);
  for (const delivery of graph.events.deliveries) out.push(delivery.body);
  return out;
}

function expectFaithful(ir: ApiIR, graph: ApiGraph): void {
  const ops = operationsOf(ir);
  expect(graph.operations.size).toBe(ops.length);
  const keys = surfaceOperationKeys(ops.map((op) => ({ method: op.method.toUpperCase(), path: op.path, operationId: op.id })));
  expect([...graph.operations.keys()]).toEqual(keys);
  for (const name of Object.keys(ir.schemas)) {
    const decl = graph.types.get(`c:${name}` as TypeRef["id"]);
    expect(decl?.origin, `component ${name}`).toBe("component");
    expect(decl?.hint.authored).toBe(name);
  }
  const refs = graphUses(graph).filter(isTypeRef);
  const targets = new Set(refs.map((ref) => ref.id));
  for (const node of legacyNodes(ir)) {
    if (node.kind === "ref") expect(targets.has(`c:${node.name}` as TypeRef["id"]), `ref ${node.name}`).toBe(true);
  }
  // A TypeRef lands on a decl, or on a component the IR itself names without a table entry (a dangling ref).
  const legacyRefNames = new Set(legacyNodes(ir).flatMap((node) => (node.kind === "ref" ? [node.name] : [])));
  for (const id of targets) {
    if (!graph.types.has(id)) expect(id.startsWith("c:") && legacyRefNames.has(id.slice(2)) && !Object.hasOwn(ir.schemas, id.slice(2)), id).toBe(true);
  }
  for (const decl of graph.types.values()) {
    expect(decl.id.startsWith(decl.origin === "component" ? "c:" : "i:"), decl.id).toBe(true);
    expect(decl.structural).toMatch(/^sha256:[0-9a-f]{64}$/);
  }
  for (const op of graph.operations.values()) {
    expect(op.kind.source).toBe("declared");
    expect(op.kind.confidence).toBe("medium");
    expect(op.pointer.startsWith("#/legacy/")).toBe(true);
    expect(op.success && graph.responses.byId.has(op.success.response)).toBe(true);
    for (const use of op.responses) expect(graph.responses.byId.has(use.response)).toBe(true);
  }
  const omitted = graph.diagnostics.filter((row) => row.severity === "operation").length;
  expect(omitted).toBe(ir.omitted?.length ?? 0);
}

describe("graphFromLegacyIr on every fixture spec", () => {
  for (const spec of fixtureSpecs()) {
    it(spec.id, () => {
      const { ir, graph } = legacyGraph(spec.path);
      expectFaithful(ir, graph);
    });
  }
});

describe("graphFromLegacyIr on GraphQL", () => {
  it("the Linear schema: one POST endpoint keyed per field, refs kept, bearer as the inferred default", () => {
    const { ir, graph } = graphqlGraph(LINEAR);
    expectFaithful(ir, graph);
    expect(graph.source.dialect).toBe("graphql");
    for (const op of graph.operations.values()) {
      expect(op.route).toEqual({ method: "post", path: "/graphql" });
      expect(op.key).toBe(`POST /graphql#${op.operationId!.value}`);
      expect(op.graphql?.document).toContain(op.graphql!.field);
    }
    const paged = [...graph.operations.values()].filter((op) => op.pagination);
    expect(paged.length).toBeGreaterThan(0);
    for (const op of paged) expect(op.pagination!.value.scheme).toMatchObject({ kind: "cursor", in: { in: "graphqlVariable" } });
    expect(graph.auth.defaultSource).toBe("inferred");
    expect(graph.auth.schemes.get("bearer")).toMatchObject({ kind: "bearer" });
    expect(graph.auth.default).toEqual([{ schemes: [{ scheme: "bearer", scopes: [] }] }]);
  });

  it("two root fields with one name get the operation id after the key", () => {
    const sdl = `schema { query: Query mutation: Mutation }
type Query { review(id: ID!): User }
type Mutation { review(input: ReviewInput!): User }
input ReviewInput { teamId: ID! score: Int }
type User { id: ID! name: String }
`;
    const { ir, graph } = graphqlGraph("dup.graphql", sdl);
    expectFaithful(ir, graph);
    expect([...graph.operations.keys()]).toEqual(["POST /graphql#review", "POST /graphql#mutation_review"]);
    const mutation = graph.operations.get("POST /graphql#mutation_review")!;
    const body = mutation.body!.media[0]!.type!;
    expect(isTypeRef(body)).toBe(true);
    const variables = graph.types.get((body as TypeRef).id)!;
    expect(variables.origin).toBe("inline");
    expect(variables.shape.kind === "object" && variables.shape.fields.map((field) => [field.wire, isTypeRef(field.type) ? field.type.id : "scalar"]))
      .toEqual([["input", "c:ReviewInput"]]);
  });
});

const SPEC = `openapi: 3.1.0
info: { title: Shapes, version: "1.0" }
servers: [{ url: "https://api.example.com/v1" }]
paths:
  /messages:
    post:
      operationId: createMessage
      x-lockstep-name: messages.send
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/Message" }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                title: Receipt
                properties:
                  id: { type: string }
                  owner:
                    $ref: "#/components/schemas/Person"
                    nullable: true
        "404":
          description: missing
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Error" }
  /messages?beta=true:
    post:
      operationId: createMessageBeta
      responses:
        "200": { description: ok }
  /people/{id}:
    get:
      operationId: getPerson
      deprecated: true
      parameters:
        - { name: id, in: path, required: true, schema: { type: string } }
        - { name: tags, in: query, style: pipeDelimited, explode: false, schema: { type: array, items: { type: string } } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Person" }
components:
  schemas:
    Person:
      type: object
      required: [id]
      properties:
        id: { type: string }
        manager: { $ref: "#/components/schemas/Person" }
    Message:
      type: object
      properties:
        to: { $ref: "#/components/schemas/Person" }
        kind: { type: string, enum: [text, image] }
    Error:
      type: object
      properties:
        code: { type: integer }
webhooks:
  messageSent:
    post:
      requestBody:
        content:
          application/json:
            schema: { $ref: "#/components/schemas/Message" }
      responses:
        "200": { description: ok }
`;

describe("graphFromLegacyIr keeps what the legacy IR says", () => {
  const ir = parseV1("shapes.yaml", SPEC);
  const graph = graphFromLegacyIr(ir, metaOf("shapes.yaml", SPEC));

  it("turns component copies into refs, nullable at the use, and a titled inline object into an inline decl", () => {
    expectFaithful(ir, graph);
    const create = graph.operations.get("POST /messages#createMessage")!;
    expect(create.body!.media[0]!.type).toMatchObject({ id: "c:Message", nullable: false });
    const success = graph.responses.byId.get(create.success!.response)!;
    const receiptRef = success.content[0]!.type as TypeRef;
    expect(receiptRef.id).toBe("i:POST /messages#createMessage/res.200");
    const receipt = graph.types.get(receiptRef.id)!;
    expect(receipt.doc?.title).toBe("Receipt");
    expect(receipt.hint).toMatchObject({ owner: "POST /messages#createMessage", role: "response" });
    const owner = receipt.shape.kind === "object" ? receipt.shape.fields.find((field) => field.wire === "owner") : undefined;
    expect(owner?.type).toMatchObject({ id: "c:Person", nullable: true });
    const person = graph.types.get("c:Person" as TypeRef["id"])!;
    expect(person.shape.kind === "object" && person.shape.fields.find((field) => field.wire === "manager")?.type).toMatchObject({ id: "c:Person" });
    const message = graph.types.get("c:Message" as TypeRef["id"])!;
    const kind = message.shape.kind === "object" ? message.shape.fields.find((field) => field.wire === "kind")!.type as TypeRef : undefined;
    expect(graph.types.get(kind!.id)?.shape).toEqual({ kind: "enum", base: "string", values: ["text", "image"], open: false });
    expect(kind!.id).toBe("i:c:Message/p.kind");
  });

  it("keys a beta twin by operation id and links it to the operation it is a variant of", () => {
    const beta = graph.operations.get("POST /messages#createMessageBeta")!;
    expect(beta.variant).toEqual({ of: "POST /messages#createMessage", name: "beta" });
    expect(beta.dispatch?.query).toEqual({ beta: "true" });
  });

  it("carries x-lockstep-name, the legacy grouping, errors, params, deprecation and webhooks", () => {
    const create = graph.operations.get("POST /messages#createMessage")!;
    expect(create.grouping.hints?.lockstepName).toMatchObject({ value: "messages.send", source: "declared", confidence: "medium" });
    expect(create.grouping.hints?.group?.value).toEqual([ir.resources.find((r) => r.operations.some((op) => op.id === "createMessage"))!.name]);
    expect(create.errors).toEqual([{ status: 404, response: "i:POST /messages#createMessage#404" }]);
    expect(graph.responses.byId.get("i:POST /messages#createMessage#404" as never)!.content[0]!.type).toMatchObject({ id: "c:Error" });
    const get = graph.operations.get("GET /people/{id}")!;
    expect(get.deprecated).toBeDefined();
    expect(get.params.map((param) => [param.in, param.wire, param.style])).toEqual([
      ["path", "id", { style: "simple", explode: false }],
      ["query", "tags", { style: "pipeDelimited", explode: false }],
    ]);
    expect(graph.events.deliveries).toMatchObject([{ name: "messageSent", method: "post", source: "webhooks", body: { id: "c:Message" } }]);
    expect(graph.api.baseUrl).toBe("https://api.example.com/v1");
  });

  it("reads an old ir.json the same way", () => {
    const text = readFileSync("test/fixtures/graph-infra/harbor-ir.v1.json", "utf8");
    const api = JSON.parse(text) as ApiIR;
    const graph = graphFromLegacyIr(api, { dialect: "openapi3.0", digest: "sha256:0" as never, inputBytes: 0 });
    expectFaithful(api, graph);
  });
});

describe("graphFromLegacyIr on mutually recursive cuts", () => {
  it("ends when a ref substitution hands the comparison between two table entries forever (Cloudflare's clause unions)", () => {
    // A and B each hold the other's expansion cut back at themselves. A named copy whose
    // field is a ref to A, compared with the table field that holds A's expansion,
    // substitutes A, then B, then A again on the same expansion node with no descent.
    const text = "openapi: 3.0.3\ninfo: { title: Loop, version: '1' }\npaths:\n  /holders:\n    get:\n      operationId: getHolder\n      responses:\n        '200':\n          description: ok\n          content:\n            application/json:\n              schema: { $ref: '#/components/schemas/Holder' }\ncomponents:\n  schemas:\n    Holder: { type: object, properties: { v: { type: string } } }\n";
    const ir = parseV1("loop.yaml", text);
    const str: Schema = { kind: "string", nullable: false };
    const aExpansion: Schema = { kind: "union", nullable: false, variants: [str, { kind: "array", nullable: false, items: { kind: "ref", name: "B" } }] };
    const bExpansion: Schema = { kind: "union", nullable: false, variants: [str, { kind: "array", nullable: false, items: { kind: "ref", name: "A" } }] };
    ir.schemas.A = { kind: "union", nullable: false, variants: [str, { kind: "array", nullable: false, items: bExpansion }] };
    ir.schemas.B = { kind: "union", nullable: false, variants: [str, { kind: "array", nullable: false, items: aExpansion }] };
    ir.schemas.Holder = { kind: "object", name: "Holder", properties: { v: aExpansion }, required: [], additional: false, nullable: false };
    const op = operationsOf(ir).find((entry) => entry.id === "getHolder")!;
    op.success = { kind: "object", name: "Holder", properties: { v: { kind: "ref", name: "A" } }, required: [], additional: false, nullable: false };
    const graph = graphFromLegacyIr(ir, metaOf("loop.yaml", text));
    const success = graph.operations.get("GET /holders")!.success!;
    expect(graph.responses.byId.get(success.response)!.content[0]!.type).toMatchObject({ id: "c:Holder" });
  });
});
