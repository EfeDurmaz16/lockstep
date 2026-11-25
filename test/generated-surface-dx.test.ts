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
    const py = pySdkSource(files) ?? "";
    const rawDeclarations = py.match(/(?:async )?def listOrders\(self, query: Optional\[OrdersListParams\] = None/g) ?? [];

    expect(py).toContain("class OrdersListParams(TypedDict):");
    expect(py).toContain("cursor: NotRequired[str]");
    expect(py).toContain("limit: NotRequired[int]");
    // Sync and async raw operation mixins (RawAPI inherits them) and their with_raw_response wrappers.
    expect(rawDeclarations).toHaveLength(4);
    expect(py.match(/def paginate\(self, query: Optional\[OrdersListParams\] = None, \*, max_retries: Optional\[int\] = None, timeout: Optional\[float\] = None\) -> (?:Async)?Iterator\[(?!object\])[^\]]+\]/g)).toHaveLength(2);
    // The resource class defines list(), so its annotations use the shadow-safe typing.List.
    expect(py.match(/def list_all\(self, query: Optional\[OrdersListParams\] = None, \*, max_retries: Optional\[int\] = None, timeout: Optional\[float\] = None\) -> List\[(?!object\])[^\]]+\]/g)).toHaveLength(2);
    expect(py).toMatch(/def list\(self, \*, cursor: Union\[str, _NotGiven\]/);
    expect(py).not.toMatch(/def listOrders\(self, query: Optional\[dict\[str, object\]\]/);

    const surface = gatePublicSdkSurface(api, files);
    const listOrderMismatches = surface.mismatches.filter((item) => item.operationRef === "listOrders");
    expect(listOrderMismatches.flatMap((item) => Array.isArray(item.actual) ? item.actual : [])).not.toContain("query:object");
  });
});
