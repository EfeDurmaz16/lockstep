import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSurfacePlan, generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
import { gatePublicSdkSurface } from "../src/sdk-quality-surface.js";

function harbor() {
  const path = resolve("examples/harbor/openapi.yaml");
  const api = parseOpenApi(path, readFileSync(path, "utf8"));
  return { api, files: generateSurfaces(api).files };
}

describe("generated public-surface DX", () => {
  it("keeps nested collection operations on one parent resource across every surface", () => {
    const { api, files } = harbor();
    const plan = buildSurfacePlan(api);
    const list = plan.operations.find((operation) => operation.operationId === "listOrderItems")!;
    const add = plan.operations.find((operation) => operation.operationId === "addOrderItem")!;

    expect(list.semantic.ts).toMatchObject({ resource: "orders", method: "listItems" });
    expect(list.semantic.py).toMatchObject({ resource: "orders", method: "list_items" });
    expect(list.cli).toEqual({ resource: "orders", command: "listItems" });
    expect(list.mcp).toEqual({ resource: "orders", verb: "listItems" });
    expect(list.docs).toEqual({ resource: "orders", method: "listItems" });
    expect(add.semantic.ts).toMatchObject({ resource: "orders", method: "addItem" });
    expect(add.semantic.py).toMatchObject({ resource: "orders", method: "add_item" });
    expect(add.cli).toEqual({ resource: "orders", command: "addItem" });
    expect(add.mcp).toEqual({ resource: "orders", verb: "addItem" });
    expect(add.docs).toEqual({ resource: "orders", method: "addItem" });

    const surface = gatePublicSdkSurface(api, files, plan);
    expect(surface.mismatches.filter((item) =>
      item.operationRef === "listOrderItems" || item.operationRef === "addOrderItem",
    ).some((item) => item.code === "primary.path-fragment-pseudo-resource")).toBe(false);
    expect(files["sdk.ts"]).not.toContain("ordersItems:");
    expect(files["sdk.py"]).not.toContain("self.orders_items =");
  });

  it("uses one generated query shape across Python sync, async, raw, and pager entrypoints", () => {
    const { api, files } = harbor();
    const py = files["sdk.py"] ?? "";
    const rawDeclarations = py.match(/(?:async )?def listOrders\(self, query: Optional\[OrdersListParams\] = None/g) ?? [];

    expect(py).toContain("class OrdersListParams(TypedDict):");
    expect(py).toContain("cursor: NotRequired[str]");
    expect(py).toContain("limit: NotRequired[int]");
    expect(rawDeclarations).toHaveLength(6);
    expect(py.match(/def paginate\(self, \*, query: Optional\[OrdersListParams\] = None\)/g)).toHaveLength(2);
    expect(py.match(/def list_all\(self, \*, query: Optional\[OrdersListParams\] = None\)/g)).toHaveLength(2);
    expect(py).toMatch(/def list\(self, \*, cursor: Union\[str, _NotGiven\]/);
    expect(py).not.toMatch(/def listOrders\(self, query: Optional\[dict\[str, object\]\]/);

    const surface = gatePublicSdkSurface(api, files);
    const listOrderMismatches = surface.mismatches.filter((item) => item.operationRef === "listOrders");
    expect(listOrderMismatches.flatMap((item) => Array.isArray(item.actual) ? item.actual : [])).not.toContain("query:object");
  });
});
