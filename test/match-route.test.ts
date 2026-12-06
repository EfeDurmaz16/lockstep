import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { operationFor } from "../src/docs/bind.js";
import { loadSpecView } from "../src/read/spec-view.js";
import { compileRoutes, matchAll, matchRoute, pathShape, routeShape, templatePattern } from "../src/match/route.js";
import { parseOpenApi } from "./helpers/compat.js";

const table = compileRoutes([
  { method: "GET", path: "/orders", value: "list" },
  { method: "POST", path: "/orders", value: "create" },
  { method: "GET", path: "/orders/{id}", value: "get" },
  { method: "DELETE", path: "/orders/{id}", value: "delete" },
  { method: "POST", path: "/orders/export", value: "export" },
  { method: "GET", path: "/orders/{id}/items/{itemId}", value: "item" },
  { method: "GET", path: "/files/{name}.json", value: "file" },
  { method: "GET", path: "/", value: "root" },
]);

describe("matchRoute", () => {
  it("matches a template and names its parameters", () => {
    expect(matchRoute(table, "GET", "/orders/o_1/items/i%202")).toEqual({
      kind: "match",
      value: "item",
      template: "/orders/{id}/items/{itemId}",
      params: { id: "o_1", itemId: "i 2" },
      path: "/orders/o_1/items/i%202",
    });
  });

  it("a literal segment beats a hole, whatever the row order", () => {
    expect(matchRoute(table, "POST", "/orders/export")).toMatchObject({ kind: "match", value: "export" });
    const reversed = compileRoutes([...table.rows].reverse());
    expect(matchRoute(reversed, "POST", "/orders/export")).toMatchObject({ kind: "match", value: "export" });
    // The concrete path names the route whatever its methods (OpenAPI matches concrete paths
    // before templated ones): GET on it is a wrong method, not GET /orders/{id} with id=export.
    // Changed on purpose in F1: the first kernel picked the method before the path.
    expect(matchRoute(table, "GET", "/orders/export")).toEqual({ kind: "wrong-method", template: "/orders/export", allowed: ["POST"], path: "/orders/export" });
  });

  it("ignores a trailing slash, the query string and the method case", () => {
    expect(matchRoute(table, "get", "/orders/?limit=2&cursor=x")).toMatchObject({ kind: "match", value: "list" });
    expect(matchRoute(table, "GET", "/")).toMatchObject({ kind: "match", value: "root" });
  });

  it("HEAD falls back to GET", () => {
    expect(matchRoute(table, "HEAD", "/orders/o_1")).toMatchObject({ kind: "match", value: "get" });
  });

  it("names the allowed methods when the path matches and the method does not", () => {
    expect(matchRoute(table, "PATCH", "/orders/o_1")).toEqual({ kind: "wrong-method", template: "/orders/{id}", allowed: ["DELETE", "GET"], path: "/orders/o_1" });
    // allowed is the methods of the template that names the route (Changed on purpose in F1:
    // it listed every method of every template that matched).
    expect(matchRoute(table, "PUT", "/orders/export")).toEqual({ kind: "wrong-method", template: "/orders/export", allowed: ["POST"], path: "/orders/export" });
    expect(matchRoute(table, "DELETE", "/orders/export")).toEqual({ kind: "wrong-method", template: "/orders/export", allowed: ["POST"], path: "/orders/export" });
  });

  it("a concrete path on another method is wrong-method, not the templated sibling", () => {
    const users = compileRoutes([
      { method: "GET", path: "/users/{id}", value: "get" },
      { method: "DELETE", path: "/users/me", value: "delete-me" },
    ]);
    expect(matchRoute(users, "GET", "/users/me")).toEqual({ kind: "wrong-method", template: "/users/me", allowed: ["DELETE"], path: "/users/me" });
    expect(matchRoute(users, "GET", "/users/u_1")).toMatchObject({ kind: "match", value: "get", params: { id: "u_1" } });
  });

  it("ranks every base-path variant together: a stripped server base counts as literal", () => {
    const based = compileRoutes(
      [
        { method: "GET", path: "/{tenant}/orders", value: "tenant" },
        { method: "GET", path: "/orders", value: "orders" },
      ],
      { basePaths: ["/v1"] },
    );
    expect(matchRoute(based, "GET", "/v1/orders")).toEqual({ kind: "match", value: "orders", template: "/orders", params: {}, path: "/orders" });
    expect(matchRoute(based, "GET", "/acme/orders")).toMatchObject({ kind: "match", value: "tenant", params: { tenant: "acme" } });
  });

  it("puts the base in front only when asked (a docs example that leaves it out)", () => {
    const rows = [{ method: "GET", path: "/v1/orders", value: "orders" }];
    expect(matchRoute(compileRoutes(rows, { basePaths: ["/v1"] }), "GET", "/orders")).toEqual({ kind: "none" });
    expect(matchRoute(compileRoutes(rows, { basePaths: ["/v1"], prependBase: true }), "GET", "/orders")).toMatchObject({ kind: "match", value: "orders" });
  });

  it("matchAll returns every row of one method and template, most specific first", () => {
    const versioned = compileRoutes([
      { method: "POST", path: "/graphql", value: "query-a" },
      { method: "POST", path: "/graphql", value: "query-b" },
      { method: "GET", path: "/items/{id}", value: "item" },
      { method: "GET", path: "/items/latest", value: "latest" },
    ]);
    expect(matchRoute(versioned, "POST", "/graphql")).toMatchObject({ value: "query-a" });
    expect(matchAll(versioned, "POST", "/graphql").map((hit) => hit.value)).toEqual(["query-a", "query-b"]);
    expect(matchAll(versioned, "GET", "/items/latest").map((hit) => hit.value)).toEqual(["latest", "item"]);
    expect(matchAll(versioned, "HEAD", "/items/x").map((hit) => hit.value)).toEqual(["item"]);
    expect(matchAll(versioned, "DELETE", "/items/x")).toEqual([]);
  });

  it("a hole is one segment: a path parameter with a slash must be percent-encoded", () => {
    const contents = compileRoutes([{ method: "GET", path: "/repos/{owner}/{repo}/contents/{path}", value: "contents" }]);
    expect(matchRoute(contents, "GET", "/repos/o/r/contents/src/x.ts")).toEqual({ kind: "none" });
    expect(matchRoute(contents, "GET", "/repos/o/r/contents/src%2Fx.ts")).toMatchObject({ kind: "match", params: { owner: "o", repo: "r", path: "src/x.ts" } });
  });

  it("a docs placeholder in the request path fills a hole, never a literal", () => {
    const users = compileRoutes([
      { method: "GET", path: "/users/{id}", value: "get" },
      { method: "GET", path: "/users/me", value: "me" },
    ]);
    expect(matchRoute(users, "GET", "/users/:id")).toMatchObject({ kind: "match", value: "get", params: { id: ":id" } });
    expect(matchRoute(users, "GET", "/users/{id}")).toMatchObject({ kind: "match", value: "get" });
  });

  it("returns none for an unknown path and for an empty hole", () => {
    expect(matchRoute(table, "GET", "/customers")).toEqual({ kind: "none" });
    expect(matchRoute(table, "GET", "/orders//items/x")).toEqual({ kind: "none" });
  });

  it("matches a hole inside a segment", () => {
    expect(matchRoute(table, "GET", "/files/report.json")).toMatchObject({ kind: "match", value: "file", params: { name: "report" } });
    expect(matchRoute(table, "GET", "/files/report.xml")).toEqual({ kind: "none" });
  });

  it("matches a mixed segment whose literal text the client percent-encoded", () => {
    const actions = compileRoutes([{ method: "POST", path: "/users/{id}:activate", value: "activate" }]);
    expect(matchRoute(actions, "POST", "/users/1%3Aactivate")).toMatchObject({ kind: "match", params: { id: "1" } });
    expect(matchRoute(actions, "POST", "/users/a%20b:activate")).toMatchObject({ kind: "match", params: { id: "a b" } });
    expect(matchRoute(actions, "POST", "/users/1%3Adeactivate")).toEqual({ kind: "none" });
  });

  it("strips a server base path the request carries", () => {
    const based = compileRoutes(table.rows, { basePaths: ["/api/v2", "/api"] });
    expect(matchRoute(based, "GET", "/api/v2/orders/o_9")).toMatchObject({ kind: "match", value: "get", params: { id: "o_9" } });
    expect(matchRoute(based, "GET", "/api/orders")).toMatchObject({ kind: "match", value: "list" });
    expect(matchRoute(based, "GET", "/orders")).toMatchObject({ kind: "match", value: "list" });
    expect(matchRoute(table, "GET", "/api/v2/orders/o_9")).toEqual({ kind: "none" });
  });

  it("accepts :id and <id> notations in a template", () => {
    const colon = compileRoutes([{ method: "GET", path: "/users/:userId", value: 1 }]);
    expect(matchRoute(colon, "GET", "/users/42")).toMatchObject({ params: { userId: "42" } });
  });
});

describe("templatePattern", () => {
  it("anchors the template with one group per hole", () => {
    const { source, names } = templatePattern("/orders/{id}/items/{itemId}");
    expect(names).toEqual(["id", "itemId"]);
    const re = new RegExp(source);
    expect(re.exec("/orders/a/items/b")?.slice(1)).toEqual(["a", "b"]);
    expect(re.test("/orders/a/items/b/")).toBe(true);
    expect(re.test("/orders/a/items")).toBe(false);
    expect(re.test("/x/orders/a/items/b")).toBe(false);
  });

  it("escapes literal text and handles the root and mixed segments", () => {
    expect(new RegExp(templatePattern("/v1.0/files/{name}.json").source).test("/v1x0/files/a.json")).toBe(false);
    expect(new RegExp(templatePattern("/v1.0/files/{name}.json").source).test("/v1.0/files/a.json")).toBe(true);
    expect(new RegExp(templatePattern("/").source).test("/")).toBe(true);
  });
});

describe("moved path helpers", () => {
  it("keep their behavior", () => {
    expect(pathShape("/form/{formID}/files/")).toBe("/form/{}/files");
    expect(routeShape("GET", "/users/:id")).toBe("GET /users/{}");
  });
});

// docs-check, serve and the raw oracle route through the kernel matcher. docs-check binds a docs
// request to an operation with operationFor (src/docs/bind.ts) on SpecView.table, and must give the
// kernel's answer on one table, including the case where the v1 matcher differed on purpose (listed
// with the reason). Ported from the v1 routeDocPath adapter in stage F2.
describe("docs-check routes through the kernel matcher", () => {
  const spec = `openapi: 3.1.0
info: { title: Diff, version: "1" }
servers: [{ url: "https://api.example.test/v1" }]
paths:
  /orders:
    get: { operationId: listOrders, responses: { "200": { description: ok } } }
    post: { operationId: createOrder, responses: { "201": { description: ok } } }
  /orders/{id}:
    parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
    get: { operationId: getOrder, responses: { "200": { description: ok } } }
    delete: { operationId: deleteOrder, responses: { "204": { description: ok } } }
  /orders/export:
    post: { operationId: exportOrders, responses: { "200": { description: ok } } }
  /orders/{id}/items/{itemId}:
    parameters:
      - { name: id, in: path, required: true, schema: { type: string } }
      - { name: itemId, in: path, required: true, schema: { type: string } }
    get: { operationId: getItem, responses: { "200": { description: ok } } }
  /users/{id}:
    parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
    get: { operationId: getUser, responses: { "200": { description: ok } } }
  /users/me:
    delete: { operationId: deleteMe, responses: { "204": { description: ok } } }
  /{tenant}/reports:
    parameters: [{ name: tenant, in: path, required: true, schema: { type: string } }]
    get: { operationId: tenantReports, responses: { "200": { description: ok } } }
  /reports:
    get: { operationId: reports, responses: { "200": { description: ok } } }
`;
  const ir = parseOpenApi("diff.yaml", spec);
  const ops = ir.resources.flatMap((resource) => resource.operations);
  const dir = mkdtempSync(join(tmpdir(), "match-route-docs-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "diff.yaml"), spec);
  const view = loadSpecView([join(dir, "diff.yaml")]);
  const kernel = compileRoutes(
    ops.map((op) => ({ method: op.method, path: op.path, value: op.id })),
    { basePaths: ["/v1"], prependBase: true },
  );
  /** The kernel's answer: "match <template>" or "none" (wrong-method is not a binding either). */
  const answer = (method: string, path: string): string => {
    const hit = matchRoute(kernel, method, path);
    return hit.kind === "match" ? `match ${hit.template}` : "none";
  };
  /** docs-check's binding: the operation key's path, or none. */
  const docs = (method: string, path: string): string => {
    const key = operationFor(method, path, undefined, { table: view.table, basePaths: view.basePaths });
    return key ? `match ${key.slice(key.indexOf(" ") + 1)}` : "none";
  };
  // docs-check binds a pathname (its callers strip the query); the kernel ignores a query itself.
  const agree: Array<[string, string]> = [
    ["GET", "/orders"],
    ["POST", "/orders"],
    ["GET", "/orders/o_1"],
    ["PATCH", "/orders/o_1"],
    ["POST", "/orders/export"],
    ["GET", "/orders/export"],
    ["DELETE", "/orders/export"],
    ["GET", "/orders/o_1/items/i%202"],
    ["HEAD", "/orders/o_1"],
    ["GET", "/v1/orders/o_1"],
    ["GET", "/orders/o_1/"],
    ["GET", "/users/me"],
    ["DELETE", "/users/me"],
    ["GET", "/users/u_1"],
    ["GET", "/customers"],
    ["GET", "/acme/reports"],
  ];
  /** Where docs-check's old matcher answered differently. It scored a longer template higher, so with
   *  base /v1 it read /v1/reports as tenant "v1"; the kernel counts the stripped server base as literal
   *  and picks /reports, and docs-check now gives that answer too (changed on purpose with the swap). */
  const intended: Array<[string, string, string, string]> = [["GET", "/v1/reports", "match /reports", "match /reports"]];

  it.each(agree)("%s %s: same answer", (method, path) => {
    expect(answer(method, path)).toBe(docs(method, path));
  });
  it.each(intended)("%s %s: kernel %s, docs-check %s (was match /{tenant}/reports)", (method, path, kernelAnswer, docsAnswer) => {
    expect(answer(method, path)).toBe(kernelAnswer);
    expect(docs(method, path)).toBe(docsAnswer);
  });
});
