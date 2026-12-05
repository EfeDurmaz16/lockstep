import { tsSdkSource, pySdkSource } from "./helpers/kit-source.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { buildSurfacePlan } from "./helpers/compat.js";
import { gatePublicSdkSurface } from "../src/sdk-quality-surface.js";

function harbor() {
  const path = resolve("examples/harbor/openapi.yaml");
  const api = parseOpenApi(path, readFileSync(path, "utf8"));
  return { api, files: generateSurfaces(api).files };
}

function nestedInflectionProbe() {
  const response = {
    "200": {
      description: "ok",
      content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
    },
  };
  const paths = Object.fromEntries([
    ["releases", "Release"],
    ["responses", "Response"],
    ["status", "Status"],
    ["news", "News"],
    ["categories", "Category"],
    ["classes", "Class"],
  ].map(([wire, singular]) => [
    `/projects/{project_id}/${wire}/{id}`,
    {
      get: {
        operationId: `get${singular}`,
        parameters: [
          { name: "project_id", in: "path", required: true, schema: { type: "string" } },
          { name: "id", in: "path", required: true, schema: { type: "string" } },
        ],
        responses: response,
      },
    },
  ]));
  return parseOpenApi("nested-inflection.json", JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Nested Inflection Probe", version: "1" },
    paths,
  }));
}

describe("generated public-surface DX", () => {
  it("keeps nested collection operations on one parent resource across every surface", () => {
    const { api, files } = harbor();
    const plan = buildSurfacePlan(api);
    const list = plan.operations.find((operation) => operation.operationId === "listOrderItems")!;
    const add = plan.operations.find((operation) => operation.operationId === "addOrderItem")!;

    expect(list.semantic.ts).toMatchObject({ resource: "orders", method: "listItems" });
    expect(list.semantic.py).toMatchObject({ resource: "orders", method: "list_items" });
    // The CLI spells the same decision in kebab-case; the camel spelling still dispatches.
    expect(list.cli).toEqual({ resource: "orders", command: "list-items" });
    expect(list.mcp).toEqual({ resource: "orders", verb: "listItems" });
    expect(list.docs).toEqual({ resource: "orders", method: "listItems" });
    expect(add.semantic.ts).toMatchObject({ resource: "orders", method: "addItem" });
    expect(add.semantic.py).toMatchObject({ resource: "orders", method: "add_item" });
    expect(add.cli).toEqual({ resource: "orders", command: "add-item" });
    expect(add.mcp).toEqual({ resource: "orders", verb: "addItem" });
    expect(add.docs).toEqual({ resource: "orders", method: "addItem" });

    const surface = gatePublicSdkSurface(api, files, plan);
    expect(surface.mismatches.filter((item) =>
      item.operationRef === "listOrderItems" || item.operationRef === "addOrderItem",
    ).some((item) => item.code === "primary.path-fragment-pseudo-resource")).toBe(false);
    expect(tsSdkSource(files)).not.toContain("ordersItems:");
    expect(pySdkSource(files)).not.toContain("self.orders_items =");
  });

  it("inflects nested entity names conservatively across every generated surface", () => {
    const plan = buildSurfacePlan(nestedInflectionProbe());
    const expected = new Map([
      ["getRelease", "getRelease"],
      ["getResponse", "getResponse"],
      ["getStatus", "getStatus"],
      ["getNews", "getNews"],
      ["getCategory", "getCategory"],
      ["getClass", "getClass"],
    ]);

    for (const operation of plan.operations) {
      const method = expected.get(operation.operationId);
      expect(method, operation.operationId).toBeDefined();
      const pythonMethod = method!.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      expect(operation.semantic.ts).toMatchObject({ resource: "projects", method });
      expect(operation.semantic.py).toMatchObject({ resource: "projects", method: pythonMethod });
      // Same word in CLI casing: getCategory is get-category.
      expect(operation.cli).toEqual({ resource: "projects", command: method!.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`) });
      expect(operation.mcp).toEqual({ resource: "projects", verb: method });
      expect(operation.docs).toEqual({ resource: "projects", method });
    }
  });

  it("uses one generated query shape across Python sync, async, raw, and pager entrypoints", () => {
    const { api, files } = harbor();
    const surface = gatePublicSdkSurface(api, files);
    const py = surface.manifests.find((manifest) => manifest.language === "python")!;
    const list = py.operations.find((operation) => operation.operationRef === "listOrders")!;
    // Read from the kit's own annotations: the query fields are typed keywords, the same on every entry point.
    const shape = (callable: typeof list.primary) => callable.parameters.map(({ name, location, type, keywordOnly }) => ({ name, location, type, keywordOnly }));
    expect(shape(list.primary).filter((parameter) => parameter.location === "query")).toEqual([
      { name: "cursor", location: "query", type: "Union[str, NotGiven]", keywordOnly: true },
      { name: "limit", location: "query", type: "Union[int, NotGiven]", keywordOnly: true },
      { name: "status", location: "query", type: expect.stringMatching(/^Union\[Literal\[/), keywordOnly: true },
      { name: "sort", location: "query", type: "Union[str, NotGiven]", keywordOnly: true },
    ]);
    for (const callable of [list.asyncPrimary!, list.raw, list.asyncRaw!]) {
      expect(callable.present, callable.coordinate).toBe(true);
      expect(shape(callable), callable.coordinate).toEqual(shape(list.primary));
    }
    // The pager is the list itself (a lazy paginator in both classes) and yields the planned item type.
    expect(list.capabilities.pagination.present).toBe(true);
    expect(list.primary.returnType).toBe("SyncPaginator[OrderType]");
    expect(list.asyncPrimary!.returnType).toBe("AsyncPaginator[OrderType]");
    const listOrderMismatches = surface.mismatches.filter((item) => item.operationRef === "listOrders");
    expect(listOrderMismatches).toEqual([]);
  });
});
