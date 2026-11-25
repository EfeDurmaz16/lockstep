import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { parseAuthoredFlows } from "../src/flows/authored.js";
import { buildFlowGraph } from "../src/flows/graph.js";
import type { DependencyEdge, FlowGraph } from "../src/flows/types.js";

/**
 * The dependency graph between operations (DESIGN 4.8): resources by path stem and the five
 * kinds of edge. Each expectation is written by hand from the fixture or from Harbor's spec.
 */
const HARBOR = "examples/harbor/openapi.yaml";
const fixture = (name: string): string => `test/fixtures/flows/${name}.yaml`;

const line = (edge: DependencyEdge): string => `${edge.evidence}: ${edge.from} -> ${edge.to} ${edge.input.in}.${edge.input.name}`;
const into = (graph: FlowGraph, to: string, input: string): DependencyEdge[] => graph.edges.filter((edge) => edge.to === to && `${edge.input.in}.${edge.input.name}` === input);
const resource = (graph: FlowGraph, name: string) => graph.resources.find((entry) => entry.name === name);

describe("buildFlowGraph on Harbor", () => {
  const graph = buildFlowGraph(openContract(HARBOR));

  it("groups operations into the resources the spec declares, in document order", () => {
    expect(graph.resources).toEqual([
      { name: "customers", idField: "id", idDeclared: true, path: "/v1/customers", list: "GET /v1/customers", create: "POST /v1/customers", get: "GET /v1/customers/{id}", update: "PATCH /v1/customers/{id}" },
      { name: "orders", idField: "id", idDeclared: true, path: "/v1/orders", list: "GET /v1/orders", create: "POST /v1/orders", get: "GET /v1/orders/{id}" },
      { name: "items", idField: "id", idDeclared: true, path: "/v1/orders/{id}/items", parent: "orders", list: "GET /v1/orders/{id}/items", create: "POST /v1/orders/{id}/items" },
      { name: "shipments", idField: "id", idDeclared: true, path: "/v1/shipments", create: "POST /v1/shipments", get: "GET /v1/shipments/{id}" },
    ]);
  });

  it("finds the order to customer edge by name and type, from the customer list and the customer create", () => {
    expect(into(graph, "POST /v1/orders", "body.customer_id")).toEqual([
      { from: "GET /v1/customers", value: { from: "list-item", itemsPath: [], field: ["id"] }, to: "POST /v1/orders", input: { in: "body", name: "customer_id" }, evidence: "name-and-type", confidence: "medium" },
      { from: "POST /v1/customers", value: { from: "body", path: ["id"] }, to: "POST /v1/orders", input: { in: "body", name: "customer_id" }, evidence: "name-and-type", confidence: "medium" },
    ]);
  });

  it("feeds an item path from the list and the create of its collection, with the place the list keeps its rows", () => {
    expect(into(graph, "GET /v1/orders/{id}", "path.id")).toEqual([
      { from: "GET /v1/orders", value: { from: "list-item", itemsPath: ["data"], field: ["id"] }, to: "GET /v1/orders/{id}", input: { in: "path", name: "id" }, evidence: "path-hierarchy", confidence: "high" },
      { from: "POST /v1/orders", value: { from: "body", path: ["id"] }, to: "GET /v1/orders/{id}", input: { in: "path", name: "id" }, evidence: "path-hierarchy", confidence: "high" },
    ]);
    expect(into(graph, "POST /v1/orders/{id}/items", "path.id").map(line)).toEqual([
      "path-hierarchy: GET /v1/orders -> POST /v1/orders/{id}/items path.id",
      "path-hierarchy: POST /v1/orders -> POST /v1/orders/{id}/items path.id",
    ]);
  });

  it("leaves nothing unfed and never joins an operation to itself", () => {
    expect(graph.unfed).toEqual([]);
    expect(graph.edges.filter((edge) => edge.from === edge.to)).toEqual([]);
  });

  it("orders edges by consumer in document order and gives the same answer twice", () => {
    const contract = openContract(HARBOR);
    const keys = contract.keys();
    const positions = graph.edges.map((edge) => keys.indexOf(edge.to as never));
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    expect(buildFlowGraph(contract)).toEqual(graph);
  });

  it("keeps an authored capture over name and type for the same producer, consumer and input", () => {
    const contract = openContract(HARBOR);
    const parsed = parseAuthoredFlows(readFileSync(fixture("harbor-chain"), "utf8"), contract);
    expect(parsed.problems).toEqual([]);
    const withAuthored = buildFlowGraph(contract, parsed.flows);
    expect(into(withAuthored, "POST /v1/orders", "body.customer_id").map((edge) => `${line(edge)} ${edge.confidence}`)).toEqual([
      "authored: POST /v1/customers -> POST /v1/orders body.customer_id certain",
      "name-and-type: GET /v1/customers -> POST /v1/orders body.customer_id medium",
    ]);
    // A capture read from a list by a row field is the first row of that list.
    expect(into(withAuthored, "GET /v1/orders/{id}/items", "path.id")[0]).toEqual(
      { from: "GET /v1/orders", value: { from: "list-item", itemsPath: ["data"], field: ["id"] }, to: "GET /v1/orders/{id}/items", input: { in: "path", name: "id" }, evidence: "authored", confidence: "certain" },
    );
    // The cursor of page one feeds page two of the same operation: not an edge between operations.
    expect(withAuthored.edges.filter((edge) => edge.input.name === "cursor")).toEqual([]);
  });
});

describe("buildFlowGraph with OpenAPI links", () => {
  const graph = buildFlowGraph(openContract(fixture("links")));

  it("keeps the link edge, not the name-and-type edge, for the same pair", () => {
    expect(into(graph, "GET /books", "query.author_id")).toEqual([
      { from: "POST /authors", value: { from: "body", path: ["id"] }, to: "GET /books", input: { in: "query", name: "author_id" }, evidence: "link", confidence: "high" },
      { from: "GET /authors", value: { from: "list-item", itemsPath: ["data"], field: ["id"] }, to: "GET /books", input: { in: "query", name: "author_id" }, evidence: "name-and-type", confidence: "medium" },
    ]);
  });

  it("keeps the link edge over path hierarchy for the create to get pair", () => {
    expect(into(graph, "GET /authors/{author_id}", "path.author_id").map(line)).toEqual([
      "link: POST /authors -> GET /authors/{author_id} path.author_id",
      "path-hierarchy: GET /authors -> GET /authors/{author_id} path.author_id",
    ]);
  });

  it("makes no edge from a link that reads the request, nor between an integer input and a string id", () => {
    expect(graph.edges).toHaveLength(4);
    expect(into(graph, "GET /books", "query.shelf_id")).toEqual([]);
  });
});

describe("buildFlowGraph with a Location header on 201", () => {
  const graph = buildFlowGraph(openContract(fixture("location")));

  it("feeds get and delete from the header when the create has no body", () => {
    expect(graph.edges.filter((edge) => edge.from === "POST /widgets")).toEqual([
      { from: "POST /widgets", value: { from: "header", name: "Location" }, to: "GET /widgets/{widget_id}", input: { in: "path", name: "widget_id" }, evidence: "location", confidence: "high" },
      { from: "POST /widgets", value: { from: "header", name: "Location" }, to: "DELETE /widgets/{widget_id}", input: { in: "path", name: "widget_id" }, evidence: "location", confidence: "high" },
    ]);
    expect(graph.unfed).toEqual([]);
  });

  it("keeps location over path hierarchy, reads the id through an envelope, and prefers PATCH as the update", () => {
    expect(resource(graph, "widgets")).toMatchObject({ idField: "widget_id", idDeclared: true, remove: "DELETE /widgets/{widget_id}" });
    expect(resource(graph, "gadgets")).toMatchObject({ idField: "gadget_id", update: "PATCH /gadgets/{id}" });
    expect(into(graph, "GET /gadgets/{id}", "path.id").map(line)).toEqual(["location: POST /gadgets -> GET /gadgets/{id} path.id"]);
    // PUT is not a role of the resource, so only the body of the create feeds it.
    expect(into(graph, "PUT /gadgets/{id}", "path.id")).toEqual([
      { from: "POST /gadgets", value: { from: "body", path: ["data", "gadget_id"] }, to: "PUT /gadgets/{id}", input: { in: "path", name: "id" }, evidence: "path-hierarchy", confidence: "high" },
    ]);
  });
});

describe("buildFlowGraph on nested collections", () => {
  const graph = buildFlowGraph(openContract(fixture("nested")));

  it("chains path-hierarchy edges three levels deep", () => {
    expect(graph.edges.filter((edge) => edge.to === "GET /orgs/{org_id}/teams/{team_id}/members/{member_id}").map(line)).toEqual([
      "path-hierarchy: GET /orgs/{org_id}/teams/{team_id}/members -> GET /orgs/{org_id}/teams/{team_id}/members/{member_id} path.member_id",
      "path-hierarchy: GET /orgs -> GET /orgs/{org_id}/teams/{team_id}/members/{member_id} path.org_id",
      "path-hierarchy: GET /orgs/{org_id}/teams -> GET /orgs/{org_id}/teams/{team_id}/members/{member_id} path.team_id",
      "path-hierarchy: POST /orgs/{org_id}/teams -> GET /orgs/{org_id}/teams/{team_id}/members/{member_id} path.team_id",
    ]);
    expect(into(graph, "GET /orgs/{org_id}/teams", "path.org_id")).toEqual([
      { from: "GET /orgs", value: { from: "list-item", itemsPath: ["items"], field: ["id"] }, to: "GET /orgs/{org_id}/teams", input: { in: "path", name: "org_id" }, evidence: "path-hierarchy", confidence: "high" },
    ]);
  });

  it("names two collections that share a last segment by their chain, and records the parent", () => {
    expect(graph.resources.map((entry) => [entry.name, entry.parent])).toEqual([
      ["orgs", undefined],
      ["teams", "orgs"],
      ["teams.members", "teams"],
      ["projects.members", undefined],
      ["regions", undefined],
      ["invoices", undefined],
    ]);
    expect(resource(graph, "regions")).toMatchObject({ idField: "id", idDeclared: false });
  });

  it("lists a required id nobody produces as unfed, and nothing a caller can fill", () => {
    // /projects has no list or create; vendor_id names no resource. org_id is fed by name and type,
    // currency_id has an example, note_id is optional, amount is not a reference, region is an enum.
    expect(graph.unfed).toEqual([
      { operationKey: "GET /projects/{project_id}/members", inputs: ["/path/project_id"] },
      { operationKey: "POST /invoices", inputs: ["/body/vendor_id"] },
    ]);
    expect(into(graph, "POST /invoices", "body.org_id").map(line)).toEqual(["name-and-type: GET /orgs -> POST /invoices body.org_id"]);
  });
});
