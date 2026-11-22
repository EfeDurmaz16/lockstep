import { describe, expect, it } from "vitest";
import { graphFromLegacyIr } from "../src/graph/from-legacy.js";
import type { ApiGraph, ServerDecl } from "../src/graph/types.js";
import { specView } from "../src/read/spec-view.js";
import { legacyGraph, metaOf } from "./fixtures/graph-infra/graphs.js";
import { parseV1 } from "./support/parse-v1/index.js";

function graphOf(name: string, text: string): ApiGraph {
  return graphFromLegacyIr(parseV1(name, text), metaOf(name, text));
}

/**
 * The legacy IR keeps only the first server and no tags, so a graph from it is
 * given the servers and tags lowering will give it (types.ts ServerDecl,
 * OperationNode.grouping.tags).
 */
function asLowered(graph: ApiGraph, servers: ServerDecl[], tags: Record<string, string[]>): ApiGraph {
  const operations = new Map([...graph.operations].map(([key, op]) => [key, { ...op, grouping: { ...op.grouping, tags: tags[key] ?? [] } }] as const));
  return { ...graph, api: { ...graph.api, servers }, operations };
}

const ORDERS = `openapi: 3.0.3
info: { title: Orders, version: "1" }
servers: [{ url: "https://api.example.com/v1" }]
paths:
  /orders:
    get:
      operationId: listOrders
      tags: [orders]
      responses: { "200": { description: ok } }
  /orders/{id}:
    get:
      operationId: getOrder
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "200": { description: ok } }
    delete:
      operationId: deleteOrder
      deprecated: true
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "204": { description: gone } }
  /orders/latest:
    get:
      operationId: latestOrder
      responses: { "200": { description: ok } }
`;

const CUSTOMERS = `openapi: 3.0.3
info: { title: Customers, version: "1" }
servers: [{ url: "https://api.example.com/v1" }]
paths:
  /customers/{customer_id}/notes:
    post:
      operationId: addNote
      parameters: [{ name: customer_id, in: path, required: true, schema: { type: string } }]
      responses: { "201": { description: made } }
`;

describe("specView", () => {
  const orders = asLowered(graphOf("orders.yaml", ORDERS), [
    { url: "https://api.example.com/v1", pointer: "#/servers/0" },
    { url: "https://{region}.example.com/{version}", variables: { region: { default: "eu" }, version: { default: "v2", enum: ["v2", "v3"] } }, pointer: "#/servers/1" },
    { url: "https://example.com/{tenant}/api", variables: { tenant: { default: "" } }, pointer: "#/servers/2" },
    { url: "https://example.com/{unset}/api", pointer: "#/servers/3" },
  ], { "GET /orders": ["orders"] });
  const view = specView(orders);

  it("lists the graph's operations in the graph's order with their tags, ids and deprecation", () => {
    expect(view.operations.map((op) => op.key)).toEqual([...orders.operations.keys()]);
    expect(view.operations.map((op) => [op.key, op.operationId, op.deprecated]).sort()).toEqual([
      ["DELETE /orders/{id}", "deleteOrder", true],
      ["GET /orders", "listOrders", false],
      ["GET /orders/latest", "latestOrder", false],
      ["GET /orders/{id}", "getOrder", false],
    ]);
    expect(view.operations.find((op) => op.key === "GET /orders")!.tags).toEqual(["orders"]);
    expect(view.operations.find((op) => op.key === "GET /orders/latest")!.tags).toEqual([]);
    expect(view.operations[0]!.source).toBe(orders.source.digest);
    expect(view.operations.every((op) => op.xPath === undefined)).toBe(true);
    expect(view.table.size).toBe(4);
  });

  it("strips a server base path, variables at their default, and skips a prefix it cannot fill", () => {
    // "/{tenant}/api" with an empty default is "//api", which is "/api"; "/{unset}/api" has no value and gives no prefix.
    expect([...view.basePaths].sort()).toEqual(["/api", "/v1", "/v2"]);
    const get = view.operations.find((op) => op.key === "GET /orders/{id}");
    expect(view.match("GET", "/v1/orders/ord_42")).toEqual({ kind: "match", value: get, template: "/orders/{id}", params: { id: "ord_42" }, path: "/orders/ord_42" });
    expect(view.match("GET", "/v2/orders")).toMatchObject({ kind: "match", template: "/orders" });
    expect(view.match("GET", "/orders")).toMatchObject({ kind: "match", template: "/orders" });
    expect(view.match("GET", "/v9/orders")).toEqual({ kind: "none" });
  });

  it("matches a real request path through matchRoute: full URL, query, literal before hole, wrong method", () => {
    expect(view.match("GET", "https://api.example.com/v1/orders/latest?expand=items")).toMatchObject({ kind: "match", template: "/orders/latest" });
    expect(view.match("delete", "/v1/orders/ord%2042")).toMatchObject({ kind: "match", value: { key: "DELETE /orders/{id}", deprecated: true }, params: { id: "ord 42" } });
    expect(view.match("POST", "/v1/orders/ord_42")).toEqual({ kind: "wrong-method", template: "/orders/{id}", allowed: ["DELETE", "GET"], path: "/orders/ord_42" });
  });

  it("joins a two-file API into one table, each operation keeping its file's digest", () => {
    const customers = graphOf("customers.yaml", CUSTOMERS);
    const both = specView([orders, customers]);
    expect(both.operations).toHaveLength(5);
    expect(both.table.size).toBe(5);
    expect(both.basePaths).toContain("/v1");
    const note = both.match("POST", "/v1/customers/cus_1/notes");
    expect(note).toMatchObject({ kind: "match", value: { key: "POST /customers/{customer_id}/notes", source: customers.source.digest }, params: { customer_id: "cus_1" } });
    expect(both.match("GET", "/v1/orders")).toMatchObject({ kind: "match", value: { source: orders.source.digest } });
    expect(customers.source.digest).not.toBe(orders.source.digest);
  });

  it("reads a fixture kit's spec: Harbor's routes under its server", () => {
    const harbor = specView(legacyGraph("examples/harbor/openapi.yaml").graph);
    expect(harbor.match("GET", "/v1/customers/cus_123")).toMatchObject({ kind: "match", value: { key: "GET /v1/customers/{id}" }, params: { id: "cus_123" } });
  });
});
