import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ApiIR, Operation, Resource } from "../src/ir.js";
import { parseOpenApi } from "../src/parse.js";
import { coverageOf, proposeScenarios, proposedYaml } from "../src/propose.js";

function wideApi(count: number): ApiIR {
  const resources: Resource[] = [];
  for (let i = 0; i < count; i += 1) {
    const name = `res${i}`;
    const list: Operation = {
      id: `${name}.list`,
      name: `${name}.list`,
      kind: "list",
      method: "get",
      path: `/v1/${name}`,
      pathParams: [],
      queryParams: [{ name: "page", schema: { kind: "integer", nullable: false }, required: false }],
      headerParams: [],
      cookieParams: [],
      bodyRequired: false,
      success: {
        kind: "object",
        properties: {
          items: { kind: "array", items: { kind: "object", properties: { id: { kind: "string", nullable: false } }, required: ["id"], additional: false, nullable: false }, nullable: false },
        },
        required: ["items"],
        additional: false,
        nullable: false,
      },
      successStatus: 200,
      destructive: false,
      idempotent: true,
      errorStatuses: [],
      pagination: { style: "page", param: "page", itemsPath: "$.items" },
    };
    const create: Operation = {
      id: `${name}.create`,
      name: `${name}.create`,
      kind: "create",
      method: "post",
      path: `/v1/${name}`,
      pathParams: [],
      queryParams: [],
      headerParams: [],
      cookieParams: [],
      body: { kind: "object", properties: { name: { kind: "string", nullable: false } }, required: ["name"], additional: false, nullable: false },
      bodyRequired: true,
      success: { kind: "object", properties: { id: { kind: "string", nullable: false } }, required: ["id"], additional: false, nullable: false },
      successStatus: 201,
      destructive: false,
      idempotent: false,
      errorStatuses: [],
    };
    const get: Operation = {
      id: `${name}.get`,
      name: `${name}.get`,
      kind: "get",
      method: "get",
      path: `/v1/${name}/{id}`,
      pathParams: [{ name: "id", schema: { kind: "string", nullable: false }, required: true }],
      queryParams: [],
      headerParams: [],
      cookieParams: [],
      bodyRequired: false,
      success: { kind: "object", properties: { id: { kind: "string", nullable: false } }, required: ["id"], additional: false, nullable: false },
      successStatus: 200,
      destructive: false,
      idempotent: true,
      errorStatuses: [404],
    };
    resources.push({
      name,
      singular: name,
      operations: [list, create, get],
    });
  }
  return {
    name: "Wide",
    version: "1",
    baseUrl: "http://127.0.0.1",
    auth: "bearer",
    resources,
    schemas: {},
    source: { openapi: "3.1.0", pathCount: count * 2, operationCount: count * 3 },
  };
}

describe("propose", () => {
  it("ranks Harbor CRUD, auth, pagination, and a lifecycle", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const orders = ir.resources.find((resource) => resource.name === "orders")?.operations.find((op) => op.kind === "list");
    expect(orders?.pagination?.style).toBe("cursor");
    expect(orders?.pagination?.itemsPath).toBe("$.data");
    expect(orders?.pagination?.cursorPath).toBe("$.next_cursor");

    const proposed = proposeScenarios(ir, 20);
    expect(proposed.some((item) => item.reason === "authentication")).toBe(true);
    expect(proposed.some((item) => item.name === "unauthorized-list")).toBe(true);
    expect(proposed.some((item) => item.reason === "list")).toBe(true);
    expect(proposed.some((item) => item.reason === "pagination")).toBe(true);
    expect(proposed.some((item) => item.reason === "lifecycle")).toBe(true);
    expect(proposed.some((item) => item.needsHuman.includes("path.id") || item.needsHuman.includes("body"))).toBe(true);
    expect(proposedYaml(ir)).toContain("TODO_");
  });

  it("does not starve retrieve on a 25-resource API at limit 20", () => {
    const ir = wideApi(25);
    const proposed = proposeScenarios(ir, 20);
    const coverage = coverageOf(ir, proposed);
    const lists = proposed.filter((item) => item.reason === "list").length;
    expect(lists).toBeLessThan(12);
    expect(proposed.some((item) => item.reason === "lifecycle" || item.reason === "retrieve")).toBe(true);
    expect(proposed.some((item) => item.reason === "create" || item.reason === "lifecycle")).toBe(true);
    expect(coverage.resourcesCovered).toBeGreaterThanOrEqual(8);
    expect(coverage.kinds.list ?? 0).toBeLessThan(coverage.scenarios);
    expect(proposed.some((item) => item.reason === "error" && item.steps.some((step) => step.expect?.status === 404))).toBe(true);
  });

  it("uses page numbers for Polar-style lists, not next_cursor", () => {
    const ir = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    const customers = ir.resources.find((resource) => resource.name === "customers");
    const list = customers?.operations.find((op) => op.kind === "list");
    expect(list?.pagination?.style).toBe("page");
    expect(list?.pagination?.itemsPath).toBe("$.items");
    expect(list?.pagination?.cursorPath).toBeUndefined();

    const proposed = proposeScenarios(ir, 20);
    const page = proposed.find((item) => item.reason === "pagination");
    expect(page?.steps.some((step) => step.query?.page === 2)).toBe(true);
    expect(page?.steps.some((step) => step.capture?.cursor === "$.next_cursor")).toBeFalsy();
    expect(proposed.some((item) => item.reason === "lifecycle")).toBe(true);
    expect(proposed.some((item) => item.reason === "authentication")).toBe(true);
    expect(proposed.some((item) => item.reason === "pagination")).toBe(true);
    expect(proposed.filter((item) => item.reason === "list").length).toBeLessThan(proposed.length);
    const coverage = coverageOf(ir, proposed);
    expect(coverage.resourcesCovered).toBeGreaterThanOrEqual(3);
  });

  it("does not emit missing-* when the get needs two path params", () => {
    const ir = parseOpenApi("undeclared-path", readFileSync(resolve("test/fixtures/undeclared-path.yaml"), "utf8"));
    const proposed = proposeScenarios(ir, 20);
    expect(proposed.some((item) => item.name.startsWith("missing-"))).toBe(false);
    const get = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "getAnything");
    expect(get?.pathParams.map((param) => param.name)).toEqual(["anything"]);
  });

  it("fills a path param without leaving TODO_symbol when the spec has no hint", () => {
    const ir = parseOpenApi("quote-symbol", readFileSync(resolve("test/fixtures/quote-symbol.yaml"), "utf8"));
    const symbol = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "getQuote")?.pathParams[0];
    expect(symbol?.example).toBeUndefined();
    const proposed = proposeScenarios(ir, 20);
    const get = proposed.find((item) => item.steps.some((step) => step.args && "symbol" in step.args));
    expect(get?.steps.some((step) => step.args?.symbol === "symbol_1")).toBe(true);
    expect(JSON.stringify(proposed)).not.toContain("TODO_symbol");
    expect(get?.needsHuman ?? []).not.toContain("path.symbol");
    expect(proposedYaml(ir, 20)).not.toContain("TODO_");
  });

  it("captures the get path field from a wrapped list, not $.0.id", () => {
    const ir = parseOpenApi("from-list-title", readFileSync(resolve("test/fixtures/from-list-title.yaml"), "utf8"));
    const proposed = proposeScenarios(ir, 20);
    const fromList = proposed.find((item) => item.name === "get-page-from-list");
    expect(fromList?.steps[0]?.capture).toEqual({ page_id: "$.results.0.title" });
    expect(fromList?.steps[1]?.args).toEqual({ title: "$page_id" });
  });

  it("keeps parent path args and binds a created id to the child path", () => {
    const ir = parseOpenApi(
      "nested-lifecycle",
      `openapi: 3.0.3
info: { title: Nested Lifecycle, version: "1" }
paths:
  /projects/{project_id}/agents/query:
    post:
      operationId: create
      parameters:
        - { in: path, name: project_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: query results
          content:
            application/json:
              schema:
                type: array
                items: { type: object }
  /projects/{project_id}/agents:
    post:
      operationId: create
      parameters:
        - { in: path, name: project_id, required: true, schema: { type: string } }
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              properties: { name: { type: string } }
      responses:
        "201":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [id]
                properties: { id: { type: string } }
  /projects/{project_id}/agents/{agent_id}:
    get:
      operationId: get
      parameters:
        - { in: path, name: agent_id, required: true, schema: { type: string } }
        - { in: path, name: project_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: found
          content:
            application/json:
              schema:
                type: object
                required: [id]
                properties: { id: { type: string } }
  /users:
    post:
      operationId: create
      responses: { "201": { description: created } }
  /users/{user_id}:
    get:
      operationId: get
      parameters:
        - { in: path, name: user_id, required: true, schema: { type: string } }
      responses: { "200": { description: found } }
`,
    );
    const agents = ir.resources.find((resource) => resource.name === "agents");
    const realCreate = agents?.operations.find((operation) => operation.path === "/projects/{project_id}/agents");
    if (!agents || !realCreate) throw new Error("agent create operation missing");
    agents.operations.unshift({
      ...realCreate,
      id: "queryAgents",
      path: "/projects/{project_id}/agents/query",
      success: { kind: "array", items: { kind: "any" }, nullable: false },
    });
    const lifecycle = proposeScenarios(ir, 20).find((item) => item.name === "agent-lifecycle");
    expect(lifecycle?.steps[0]?.operation).toBe("POST /projects/{project_id}/agents");
    expect(lifecycle?.steps[1]?.operation).toBe("GET /projects/{project_id}/agents/{agent_id}");
    expect(lifecycle?.steps[1]?.args).toEqual({
      project_id: "project_id_1",
      agent_id: "$agent_id",
    });
  });

  it("captures the matching nested field from an expandable object id", () => {
    const ir = parseOpenApi(
      "expandable-id",
      `openapi: 3.1.0
info: { title: Expandable Id, version: "1" }
paths:
  /objects/{object_id}/attributes:
    post:
      operationId: createAttribute
      parameters:
        - { in: path, name: object_id, required: true, schema: { type: string } }
      requestBody:
        content:
          application/json:
            schema: { type: object }
      responses:
        "201":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [id]
                properties:
                  id:
                    oneOf:
                      - { type: string }
                      - type: object
                        required: [workspace_id, object_id, attribute_id]
                        properties:
                          workspace_id: { type: string }
                          object_id: { type: string }
                          attribute_id: { type: string }
  /objects/{object_id}/attributes/{attribute_id}:
    get:
      operationId: getAttribute
      parameters:
        - { in: path, name: object_id, required: true, schema: { type: string } }
        - { in: path, name: attribute_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: found
          content:
            application/json:
              schema: { type: object }
`,
    );
    const lifecycle = proposeScenarios(ir, 20).find((item) => item.name === "attribute-lifecycle");
    expect(lifecycle?.steps[0]?.capture).toEqual({ attribute_id: "$.id.attribute_id" });
  });

  it("does not put a JSON body on GET scenarios", () => {
    const ir = parseOpenApi(
      "get-body",
      `openapi: 3.0.3
info: { title: Get Body, version: "1" }
paths:
  /items/search:
    get:
      operationId: GetItemsSearch
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required: [query]
              properties:
                query: { type: string }
      responses: { "200": { description: ok } }
`,
    );
    expect(ir.resources.flatMap((resource) => resource.operations)).toHaveLength(0);
    expect(ir.omitted).toContainEqual({
      method: "get",
      path: "/items/search",
      reason: "GET request body is not supported by generated transports",
    });
    expect(proposeScenarios(ir, 20)).toEqual([]);
  });

  it("synthesizes a body for an optional request body", () => {
    // bodyRequired answers "must the caller supply a body", not "should we
    // send one": the harbor PATCH regression stays visible only when the
    // proposed scenario actually exercises the optional body.
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const update = ir.resources
      .flatMap((resource) => resource.operations)
      .find((op) => op.method === "patch" && op.path === "/v1/customers/{id}");
    expect(update?.bodyRequired).toBe(false);
    const steps = proposeScenarios(ir, 50).flatMap((scenario) => scenario.steps);
    const patched = steps.find((step) => step.operation === (update ? `${update.method.toUpperCase()} ${update.path}` : "") || step.operation === update?.id);
    expect(patched).toBeTruthy();
    expect(patched?.body).toMatchObject({ email: expect.stringContaining("TODO"), name: expect.stringContaining("TODO") });
  });
});
