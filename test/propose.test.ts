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
    const step = proposeScenarios(ir, 20)
      .flatMap((scenario) => scenario.steps)
      .find((item) => item.operation === "GetItemsSearch");
    expect(step).toBeTruthy();
    expect(step?.body).toBeUndefined();
  });
});
