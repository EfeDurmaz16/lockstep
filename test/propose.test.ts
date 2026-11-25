import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ApiIR, Operation, Resource } from "../src/ir.js";
import { parseOpenApi } from "./helpers/compat.js";
import { coverageOf, proposeScenarios, proposedYaml, scenarioInputGaps } from "../src/propose.js";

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
    expect(proposedYaml(ir)).toContain("Needs human: body");
    expect(proposedYaml(ir)).not.toContain("TODO_");
    const pagination = proposed.find((item) => item.reason === "pagination");
    expect(pagination?.needsHuman).toEqual([]);
    expect(pagination?.steps).toHaveLength(1);
    expect(pagination?.steps[0]?.walkPages).toBe(3);
  });

  it("fills Amadeus-style required hints and blocks unresolved cookies", () => {
    const ir = parseOpenApi(
      "amadeus-required-inputs",
      readFileSync(resolve("test/fixtures/amadeus-required-inputs.yaml"), "utf8"),
    );
    const proposed = proposeScenarios(ir, 20);
    const expectedQuery = {
      originLocationCode: "SYD",
      destinationLocationCode: "BKK",
      departureDate: "2021-02-01",
      adults: 1,
    };
    for (const name of ["list-flight-offers", "unauthorized-list"]) {
      const scenario = proposed.find((item) => item.name === name);
      expect(scenario?.needsHuman).toEqual([]);
      expect(scenario?.steps[0]).toMatchObject({
        query: expectedQuery,
        headers: { "X-HTTP-Method-Override": "GET" },
      });
    }
    const create = proposed.find((item) => item.name === "create-flight-offer");
    expect(create?.needsHuman).toEqual(["body"]);
    expect(create?.steps[0]).toMatchObject({
      headers: { "X-HTTP-Method-Override": "POST" },
      body: { source: "source_1" },
    });
    const profiles = proposed.find((item) => item.name === "list-profiles");
    expect(profiles?.needsHuman).toEqual(["cookie.tenant"]);
    expect(profiles?.steps[0]?.cookies).toEqual({ tenant: "TODO_tenant" });
    expect(profiles ? scenarioInputGaps(ir, profiles) : []).toContain(
      "list profiles: missing required cookie.tenant",
    );
  });

  it("does not let a later resolved input erase an earlier missing input", () => {
    const ir = parseOpenApi(
      "step-local-inputs",
      `openapi: 3.0.3
info: { title: Step Local Inputs, version: "1" }
paths:
  /objects:
    post:
      operationId: createObject
      parameters:
        - { in: query, name: tenant, required: true, schema: { type: string } }
      responses:
        "201":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [id]
                properties: { id: { type: string } }
  /objects/{id}:
    get:
      operationId: getObject
      parameters:
        - { in: path, name: id, required: true, schema: { type: string } }
        - { in: query, name: tenant, required: true, schema: { type: string, default: known } }
      responses: { "200": { description: found } }
`,
    );
    const lifecycle = proposeScenarios(ir, 20).find((item) => item.name === "object-lifecycle");
    expect(lifecycle?.needsHuman).toEqual(["query.tenant"]);
    expect(lifecycle?.steps[0]?.query).toEqual({ tenant: "TODO_tenant" });
    expect(lifecycle?.steps[1]?.query).toEqual({ tenant: "known" });
    expect(lifecycle ? scenarioInputGaps(ir, lifecycle) : []).toContain(
      "create object: missing required query.tenant",
    );
  });

  it("never marks the pager's own required paging input as a human input", () => {
    const ir = parseOpenApi(
      "required-pagination",
      `openapi: 3.0.3
info: { title: Required Pagination, version: "1" }
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - { in: query, name: page, required: true, schema: { type: integer } }
      responses:
        "200":
          description: found
          content:
            application/json:
              schema:
                type: object
                required: [items]
                properties:
                  items: { type: array, items: { type: object } }
`,
    );
    const pagination = proposeScenarios(ir, 20).find((item) => item.reason === "pagination");
    expect(pagination?.steps.map((step) => step.query)).toEqual([{ page: 1 }, { page: 2 }]);
    expect(pagination?.needsHuman).toEqual([]);
    expect(scenarioInputGaps(ir, pagination!)).toEqual([]);
  });

  it("keeps a body pager walk when a captured cursor has the wrong JSON type", () => {
    const ir = parseOpenApi(
      "body-cursor-type",
      `openapi: 3.0.3
info: { title: Body Cursor Type, version: "1" }
paths:
  /items/list:
    post:
      operationId: listItems
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                cursor: { type: string }
                limit: { type: integer }
      responses:
        "200":
          description: found
          content:
            application/json:
              schema:
                type: object
                required: [items]
                properties:
                  items: { type: array, items: { type: object } }
                  next_cursor: { type: integer }
`,
    );
    const pagination = proposeScenarios(ir, 20).find((item) => item.reason === "pagination");
    expect(pagination?.needsHuman).toEqual([]);
    expect(pagination?.steps).toHaveLength(1);
    expect(pagination?.steps[0]?.walkPages).toBe(3);
    expect(JSON.stringify(pagination)).not.toContain("$cursor");
  });

  it("uses only schema-valid declared parameter hints", () => {
    const ir = parseOpenApi(
      "declared-parameter-types",
      `openapi: 3.0.3
info: { title: Declared Parameter Types, version: "1" }
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - in: query
          name: count
          required: true
          example: invalid
          schema: { type: integer, default: 2 }
        - in: query
          name: binding
          required: true
          example: "$count"
          schema: { type: integer }
        - in: query
          name: score
          required: true
          example: .nan
          schema: { type: number }
        - in: header
          name: X-Enabled
          required: true
          example: invalid
          schema: { type: boolean }
        - in: cookie
          name: shard
          required: true
          example: 1.5
          schema: { type: integer }
      responses: { "200": { description: found } }
`,
    );
    const list = proposeScenarios(ir, 20).find((item) => item.reason === "list");
    expect(list?.steps[0]).toMatchObject({
      query: { count: 2, binding: "TODO_binding", score: "TODO_score" },
      headers: { "X-Enabled": "TODO_X-Enabled" },
      cookies: { shard: "TODO_shard" },
    });
    expect(list?.needsHuman).toEqual([
      "query.binding",
      "query.score",
      "header.X-Enabled",
      "cookie.shard",
    ]);
    expect(list ? scenarioInputGaps(ir, list) : []).toEqual([
      "list items: missing required query.binding",
      "list items: missing required query.score",
      "list items: missing required cookie.shard",
      "list items: missing required header.X-Enabled",
    ]);
  });

  it("does not promote missing or incompatible captures", () => {
    const api = (idSchema: string) => parseOpenApi(
      `capture-${idSchema}`,
      `openapi: 3.0.3
info: { title: Capture Types, version: "1" }
paths:
  /items:
    post:
      operationId: createItem
      responses:
        "201":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [name]
                properties:
                  name: { type: string }
                  ${idSchema === "missing" ? "" : `id: { type: ${idSchema} }`}
  /items/{id}:
    get:
      operationId: getItem
      parameters:
        - { in: path, name: id, required: true, schema: { type: integer } }
      responses: { "200": { description: found } }
`,
    );
    for (const ir of [api("string"), api("missing")]) {
      const lifecycle = proposeScenarios(ir, 20).find((item) => item.name === "item-lifecycle");
      expect(lifecycle?.steps[1]?.args).toEqual({ id: "$item_id" });
      expect(lifecycle?.needsHuman).toContain("path.id");
      expect(lifecycle ? scenarioInputGaps(ir, lifecycle) : []).toContain(
        "get created item: invalid required path.id",
      );
    }

    const enumMismatch = parseOpenApi(
      "capture-enum-mismatch",
      `openapi: 3.0.3
info: { title: Capture Enum Mismatch, version: "1" }
paths:
  /items:
    post:
      operationId: createItem
      responses:
        "201":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [id]
                properties: { id: { type: string, enum: [foo] } }
  /items/{id}:
    get:
      operationId: getItem
      parameters:
        - { in: path, name: id, required: true, schema: { type: string, enum: [bar] } }
      responses: { "200": { description: found } }
`,
    );
    const lifecycle = proposeScenarios(enumMismatch, 20).find((item) => item.name === "item-lifecycle");
    expect(lifecycle?.needsHuman).toContain("path.id");
    expect(lifecycle ? scenarioInputGaps(enumMismatch, lifecycle) : []).toContain(
      "get created item: invalid required path.id",
    );
  });

  it("does not promote optional capture paths", () => {
    const ir = parseOpenApi(
      "optional-captures",
      `openapi: 3.0.3
info: { title: Optional Captures, version: "1" }
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - { in: query, name: cursor, schema: { type: string } }
      responses:
        "200":
          description: found
          content:
            application/json:
              schema:
                type: object
                required: [items]
                properties:
                  items:
                    type: array
                    items:
                      type: object
                      required: [name]
                      properties:
                        id: { type: string }
                        name: { type: string }
                  next_cursor: { type: string }
  /items/{id}:
    get:
      operationId: getItem
      parameters:
        - { in: path, name: id, required: true, schema: { type: string } }
      responses: { "200": { description: found } }
`,
    );
    const fromList = proposeScenarios(ir, 20).find((item) => item.name === "get-item-from-list");
    expect(fromList?.needsHuman).toContain("path.id");
    expect(fromList ? scenarioInputGaps(ir, fromList) : []).toContain(
      "get item from list: invalid required path.id",
    );
    const pagination = proposeScenarios(ir, 20).find((item) => item.reason === "pagination");
    expect(pagination?.needsHuman).toEqual([]);
    expect(pagination?.steps).toHaveLength(1);
    expect(pagination?.steps[0]?.walkPages).toBe(3);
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

  it("mints the missing-* id in the shape the path param declares", () => {
    const ir = parseOpenApi(
      "integer-id",
      `openapi: 3.0.3
info: { title: Integer Id, version: "1" }
paths:
  /items/{id}:
    get:
      operationId: getItem
      parameters:
        - { in: path, name: id, required: true, schema: { type: integer } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: object, required: [id], properties: { id: { type: integer } } }
        "404": { description: missing }
`,
    );
    const missing = proposeScenarios(ir, 20).find((item) => item.name.startsWith("missing-"));
    // A UUID string normalizes to NaN for an integer param, so the completion pass
    // used to replace it with 1, which the reference server has actually seeded.
    expect(missing?.steps[0]?.args).toEqual({ id: 999999999 });
    expect(missing?.steps[0]?.expect).toEqual({ status: 404 });
    expect(scenarioInputGaps(ir, missing!)).toEqual([]);
  });

  it("marks a path param it cannot synthesize as needing a human", () => {
    const ir = parseOpenApi(
      "array-path",
      `openapi: 3.0.3
info: { title: Array Path, version: "1" }
paths:
  /items/{ids}:
    get:
      operationId: getItems
      parameters:
        - { in: path, name: ids, required: true, schema: { type: array, items: { type: string } } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: object, required: [id], properties: { id: { type: string } } }
`,
    );
    const get = proposeScenarios(ir, 20).find((item) => item.steps.some((step) => step.args && "ids" in step.args));
    expect(get?.steps[0]?.args).toEqual({ ids: "TODO_ids" });
    expect(get?.needsHuman).toContain("path.ids");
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
        required: true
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
    expect(ir.omitted).toContainEqual(expect.objectContaining({
      method: "get",
      path: "/items/search",
      construct: "operation.getBody",
      reason: "GET requires a request body (query); generated transports cannot send a body on GET",
    }));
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
    // The completion pass fills the optional body with input-complete values, so
    // the pin is that the body is exercised, not that it carries placeholders.
    expect(patched?.body).toMatchObject({ email: expect.any(String), name: expect.any(String) });
  });
});
