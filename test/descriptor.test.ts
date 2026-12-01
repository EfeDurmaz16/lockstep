import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { clientConfigOf, planClient } from "../src/client/plan.js";
import { descriptorJson, descriptorOf, descriptorsOf, type OperationDescriptorData } from "../src/emit/descriptor.js";
import { openApi } from "../src/graph/lower.js";
import type { ApiGraph } from "../src/graph/types.js";

const ROOT = join(import.meta.dirname, "..");
const SPECS = [
  "examples/harbor/openapi.yaml",
  "examples/widget/openapi.yaml",
  "test/fixtures/polar-slice.yaml",
  "test/fixtures/pagination-union.yaml",
  "test/fixtures/envelope-create.yaml",
  "test/fixtures/sse.yaml",
];
const load = (rel: string): ApiGraph => {
  const spec = join(ROOT, rel);
  return openApi(spec, { text: readFileSync(spec, "utf8") }).graph;
};
const graphOf = (text: string): ApiGraph => openApi("inline.yaml", { text }).graph;

function noUndefined(value: unknown, at = "$"): string[] {
  if (value === undefined) return [at];
  if (Array.isArray(value)) return value.flatMap((item, position) => noUndefined(item, `${at}[${position}]`));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([key, item]) => noUndefined(item, `${at}.${key}`));
  return [];
}

describe("descriptorOf on the fixture specs", () => {
  for (const rel of SPECS) {
    test(`${rel}: one descriptor per operation, matching the contract, canonical and free of undefined`, () => {
      const graph = load(rel);
      const model = planClient(graph, clientConfigOf(undefined));
      for (const target of ["ts", "python", "go"] as const) {
        const descriptors = descriptorsOf(model, graph, target);
        const emitted = [...model.operations.values()].filter((contract) => contract.names[target]);
        expect([...descriptors.keys()]).toEqual(emitted.map((contract) => contract.key));
        for (const contract of emitted) {
          const descriptor = descriptors.get(contract.key)!;
          expect(descriptor.id).toBe(contract.canonical.full);
          expect(descriptor.method).toBe(contract.route.method);
          expect(descriptor.path).toBe(contract.route.path);
          expect(descriptor.retry).toBe(contract.retry.class);
          expect(descriptor.fields.map((field) => field.wire)).toEqual(contract.fields.filter((field) => field.in !== "body").map((field) => field.wire));
          expect(Boolean(descriptor.page)).toBe(Boolean(contract.page));
          expect(noUndefined(descriptor)).toEqual([]);
          const json = descriptorJson(descriptor);
          expect(JSON.parse(json)).toEqual(descriptor);
          // Canonical: keys sorted at every level, so the text does not depend on construction order.
          const reordered = JSON.parse(json, (_key, value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value)) as OperationDescriptorData;
          expect(descriptorJson(reordered)).toBe(json);
          // Pure and deterministic.
          expect(descriptorJson(descriptorOf(contract, graph, { target, transport: model.transport }))).toBe(json);
        }
      }
    });
  }

  test("Harbor: a paged list carries its step and items path, a JSON body its encoding", () => {
    const graph = load("examples/harbor/openapi.yaml");
    const model = planClient(graph, clientConfigOf(undefined));
    const descriptors = [...descriptorsOf(model, graph, "ts").values()];
    const paged = descriptors.filter((descriptor) => descriptor.page);
    expect(paged.length).toBeGreaterThan(0);
    for (const descriptor of paged) expect(["cursor", "afterId", "page", "offset", "linkHeader", "nextUrl"]).toContain(descriptor.page!.step.kind);
    const withBody = descriptors.filter((descriptor) => descriptor.body);
    expect(withBody.length).toBeGreaterThan(0);
    expect(withBody.every((descriptor) => descriptor.body!.contentType.length > 0)).toBe(true);
  });
});

describe("descriptorOf rules", () => {
  const SPEC = `openapi: 3.1.0
info: { title: Shapes, version: "1" }
servers: [{ url: https://shapes.example.com }]
components:
  securitySchemes:
    key: { type: apiKey, in: header, name: X-Key }
    other: { type: http, scheme: bearer }
security: [{ key: [] }]
paths:
  /files:
    post:
      operationId: uploadFile
      parameters:
        - { name: tags, in: query, style: pipeDelimited, explode: false, schema: { type: array, items: { type: string } } }
        - { name: X-Api-Version, in: header, required: true, schema: { type: string, enum: ["7"] } }
      requestBody:
        content:
          multipart/form-data:
            schema: { type: object, properties: { file: { type: string, format: binary }, note: { type: string } } }
      responses: { "200": { description: ok, content: { application/vnd.shapes.v2+json: { schema: { type: object, properties: { id: { type: string } } } } } } }
  /other:
    get:
      operationId: getOther
      security: [{ other: [] }]
      parameters: [{ name: X-Api-Version, in: header, required: true, schema: { type: string, enum: ["7"] } }]
      responses: { "200": { description: ok, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } } }
  /health:
    get:
      operationId: health
      security: []
      parameters: [{ name: X-Api-Version, in: header, required: true, schema: { type: string, enum: ["7"] } }]
      responses: { "200": { description: ok, content: { text/plain: { schema: { type: string } } } } }
`;

  test("styles only when they differ from the location default; multipart files; vendor accept; auth; lifted version header", () => {
    const graph = graphOf(SPEC);
    const model = planClient(graph, clientConfigOf(undefined));
    expect(model.transport.apiVersion).toEqual({ header: "X-Api-Version", value: "7", source: "declared" });
    const byId = new Map([...descriptorsOf(model, graph, "ts").values()].map((descriptor) => [descriptor.key, descriptor] as const));
    const upload = [...byId.values()].find((descriptor) => descriptor.path === "/files")!;
    expect(upload.fields).toEqual([{ wire: "tags", in: "query", style: "pipeDelimited", explode: false }]);
    expect(upload.body).toEqual({ encoding: "multipart", contentType: "multipart/form-data", files: ["file"] });
    expect(upload.accept).toBe("application/vnd.shapes.v2+json");
    expect(upload.auth).toBeUndefined();
    expect(upload.dispatch).toBeUndefined();
    const other = [...byId.values()].find((descriptor) => descriptor.path === "/other")!;
    expect(other.auth).toEqual([["other"]]);
    expect(other.retry).toBe("safe");
    const health = [...byId.values()].find((descriptor) => descriptor.path === "/health")!;
    expect(health.auth).toBe("none");
    expect(health.response).toEqual({ kind: "text" });
    // Without the transport plan the dispatch header stays on the operation.
    const contract = model.operations.get(health.key)!;
    expect(descriptorOf(contract, graph).dispatch).toEqual({ headers: { "X-Api-Version": "7" } });
  });

  test("a body media type a client sends as opaque bytes is a bytes body (read from the graph, not BodyEncoding)", () => {
    const graph = graphOf(SPEC);
    const model = planClient(graph, clientConfigOf(undefined));
    const key = [...graph.operations.values()].find((node) => node.route.path === "/files")!.key;
    const node = graph.operations.get(key)!;
    const bytesNode = { ...node, body: { ...node.body!, media: [{ mediaType: "application/octet-stream", kind: "bytes" as const, pointer: node.body!.media[0]!.pointer }], chosen: 0 } };
    const bytesGraph: ApiGraph = { ...graph, operations: new Map([...graph.operations].map(([opKey, value]) => [opKey, opKey === key ? bytesNode : value] as const)) };
    expect(descriptorOf(model.operations.get(key)!, bytesGraph).body).toEqual({ encoding: "bytes", contentType: "application/octet-stream" });
    const textNode = { ...node, body: { ...node.body!, media: [{ mediaType: "text/csv", kind: "text" as const, pointer: node.body!.media[0]!.pointer }], chosen: 0 } };
    const textGraph: ApiGraph = { ...graph, operations: new Map([...graph.operations].map(([opKey, value]) => [opKey, opKey === key ? textNode : value] as const)) };
    expect(descriptorOf(model.operations.get(key)!, textGraph).body).toEqual({ encoding: "text", contentType: "text/csv" });
  });
});

describe("review fixes", () => {
  test("a declared JSON answer with no schema is a json response, never empty (Notion GET /v1/users/{id} lost its body)", () => {
    const graph = graphOf(`openapi: 3.1.0
info: { title: Schemaless, version: "1" }
paths:
  /v1/users/{id}:
    get:
      operationId: getUser
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses:
        "200":
          description: OK
          content:
            application/json: {}
  /v1/users/{id}/ping:
    post:
      operationId: pingUser
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses:
        "204": { description: No content }
`);
    const model = planClient(graph, clientConfigOf(undefined));
    const byPath = new Map([...descriptorsOf(model, graph, "ts").values()].map((descriptor) => [descriptor.path, descriptor] as const));
    expect(byPath.get("/v1/users/{id}")?.response).toEqual({ kind: "json" });
    expect(byPath.get("/v1/users/{id}/ping")?.response).toEqual({ kind: "empty" });
  });
});

describe("descriptors the vector fixtures need", () => {
  const SPEC = `openapi: 3.1.0
info: { title: Gaps, version: "1" }
servers: [{ url: https://gaps.example.com }]
components:
  securitySchemes:
    bearerAuth: { type: http, scheme: bearer }
    basicAuth: { type: http, scheme: basic }
  schemas:
    Page:
      type: object
      required: [data]
      properties:
        data: { type: array, items: { type: object, required: [id], properties: { id: { type: string } } } }
        next_cursor: { type: [string, "null"] }
security: [{ bearerAuth: [] }, { basicAuth: [] }]
paths:
  /v1/projects/{project_id}/members:
    get:
      operationId: listProjectMembers
      parameters:
        - { name: project_id, in: path, required: true, schema: { type: string } }
        - { name: cursor, in: query, schema: { type: string } }
      responses: { "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Page" } } } } }
  /v1/search:
    post:
      operationId: searchItems
      x-fern-pagination: { cursor: $request.body#/cursor, next_cursor: $response.next_cursor, results: $response.data }
      requestBody:
        required: true
        content: { application/json: { schema: { type: object, required: [query], properties: { query: { type: string }, cursor: { type: string } } } } }
      responses: { "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Page" } } } } }
  /v1/texts:
    post:
      operationId: sendText
      requestBody: { required: true, content: { text/plain: { schema: { type: string } } } }
      responses: { "200": { description: ok, content: { application/json: { schema: { type: object } } } } }
  /v1/objects/{object_key}:
    put:
      operationId: putObject
      parameters: [{ name: object_key, in: path, required: true, schema: { type: string } }]
      requestBody: { required: true, content: { application/octet-stream: { schema: { type: string, format: binary } } } }
      responses: { "200": { description: ok, content: { application/json: { schema: { type: object } } } } }
`;
  const planned = () => {
    const graph = graphOf(SPEC);
    const model = planClient(graph, clientConfigOf(undefined));
    return { graph, model, ts: descriptorsOf(model, graph, "ts") };
  };

  test("a list under a path parameter pages, the path parameter kept on every page", () => {
    const page = planned().ts.get("GET /v1/projects/{project_id}/members")?.page;
    expect(page?.step).toMatchObject({ kind: "cursor", param: { in: "query", name: "cursor" } });
    expect(page?.items).toEqual(["data"]);
  });

  test("a POST whose owner declared its pages (x-fern-pagination) pages through its body", () => {
    const page = planned().ts.get("POST /v1/search")?.page;
    expect(page?.step).toMatchObject({ kind: "cursor", param: { in: "body", name: "cursor" } });
  });

  test("a text/plain body and an octet-stream body are sent as text and bytes, never dropped", () => {
    const { graph, ts } = planned();
    expect(graph.diagnostics.filter((row) => row.severity === "operation")).toEqual([]);
    expect(ts.get("POST /v1/texts")?.body).toEqual({ encoding: "text", contentType: "text/plain" });
    expect(ts.get("PUT /v1/objects/{object_key}")?.body).toEqual({ encoding: "bytes", contentType: "application/octet-stream" });
  });

  test("the API default keeps the spec's alternative order", () => {
    expect(planned().model.transport.defaultAuth).toEqual([["bearerAuth"], ["basicAuth"]]);
  });

  test("Go keeps TypeScript's flat deprecated alias, on the flat namespace's service", () => {
    const graph = load("runtime/vectors/specs/compat.yaml");
    const model = planClient(graph, clientConfigOf(undefined));
    const go = descriptorsOf(model, graph, "go");
    expect(go.get("GET /v1/accounts/{account_id}/gadgets")?.renamedFrom).toEqual(["Accounts.GetGadgets"]);
    expect(go.get("POST /v1/accounts/{account_id}/gadgets")?.renamedFrom).toEqual(["Accounts.CreateGadget"]);
    // An alias never takes an operation's own name: GET /v1/accounts is Accounts.Get.
    expect(model.operations.get("GET /v1/accounts")?.names.go?.path).toEqual(["Accounts", "Get"]);
  });
});
