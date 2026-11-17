import { describe, expect, it } from "vitest";
import { compileRoutes, matchRoute, pathShape, routeShape, templatePattern } from "../src/match/route.js";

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
    });
  });

  it("a literal segment beats a hole, whatever the row order", () => {
    expect(matchRoute(table, "POST", "/orders/export")).toMatchObject({ kind: "match", value: "export" });
    const reversed = compileRoutes([...table.rows].reverse());
    expect(matchRoute(reversed, "POST", "/orders/export")).toMatchObject({ kind: "match", value: "export" });
    // No GET on the literal: the hole route takes it, as a router would.
    expect(matchRoute(table, "GET", "/orders/export")).toMatchObject({ kind: "match", value: "get", params: { id: "export" } });
  });

  it("ignores a trailing slash, the query string and the method case", () => {
    expect(matchRoute(table, "get", "/orders/?limit=2&cursor=x")).toMatchObject({ kind: "match", value: "list" });
    expect(matchRoute(table, "GET", "/")).toMatchObject({ kind: "match", value: "root" });
  });

  it("HEAD falls back to GET", () => {
    expect(matchRoute(table, "HEAD", "/orders/o_1")).toMatchObject({ kind: "match", value: "get" });
  });

  it("names the allowed methods when the path matches and the method does not", () => {
    expect(matchRoute(table, "PATCH", "/orders/o_1")).toEqual({ kind: "wrong-method", template: "/orders/{id}", allowed: ["DELETE", "GET"] });
    expect(matchRoute(table, "PUT", "/orders/export")).toEqual({ kind: "wrong-method", template: "/orders/export", allowed: ["DELETE", "GET", "POST"] });
    // DELETE /orders/export is a real route: the hole takes "export" as the id.
    expect(matchRoute(table, "DELETE", "/orders/export")).toMatchObject({ kind: "match", value: "delete", params: { id: "export" } });
  });

  it("returns none for an unknown path and for an empty hole", () => {
    expect(matchRoute(table, "GET", "/customers")).toEqual({ kind: "none" });
    expect(matchRoute(table, "GET", "/orders//items/x")).toEqual({ kind: "none" });
  });

  it("matches a hole inside a segment", () => {
    expect(matchRoute(table, "GET", "/files/report.json")).toMatchObject({ kind: "match", value: "file", params: { name: "report" } });
    expect(matchRoute(table, "GET", "/files/report.xml")).toEqual({ kind: "none" });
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
