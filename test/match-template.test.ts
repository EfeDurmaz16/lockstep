import { describe, expect, it } from "vitest";
import { compileRoutes, type RouteRow } from "../src/match/route.js";
import { matchTemplate, staticSegments } from "../src/match/template.js";

function table(rows: Array<[string, string]>) {
  return compileRoutes(rows.map(([method, path]): RouteRow<string> => ({ method, path, value: `${method} ${path}` })));
}

const kinds = (matches: ReturnType<typeof matchTemplate<string>>): string[] => matches.map((match) => (match.kind === "none" ? "none" : `${match.kind}:${match.value}`));

describe("matchTemplate", () => {
  it("matches a template with differently named holes exactly", () => {
    const routes = table([["GET", "/v1/customers/{customer}"], ["POST", "/v1/customers"]]);
    expect(matchTemplate(routes, "GET", "/v1/customers/{id}")).toEqual([{ kind: "exact", value: "GET /v1/customers/{customer}", template: "/v1/customers/{customer}" }]);
    expect(matchTemplate(routes, "get", "/v1/customers/:id")[0]?.kind).toBe("exact");
  });

  it("lets a hole stand for one literal segment (Postmark /stats/outbound/{} against /stats/outbound/opens)", () => {
    const routes = table([["GET", "/stats/outbound/opens"], ["GET", "/stats/outbound/bounces"]]);
    const matches = matchTemplate(routes, "GET", "/stats/outbound/{type}");
    expect(kinds(matches)).toEqual(["hole-literal:GET /stats/outbound/opens", "hole-literal:GET /stats/outbound/bounces"]);
    expect(matches[0]).toMatchObject({ holes: 1 });
    expect(matchTemplate(routes, "GET", "/stats/outbound/{type}", { holeForLiteral: false })).toEqual([]);
  });

  it("compares static segments without case unless told otherwise", () => {
    const routes = table([["GET", "/Invoices/{InvoiceID}"]]);
    expect(matchTemplate(routes, "GET", "/invoices/{id}")[0]?.kind).toBe("exact");
    expect(matchTemplate(routes, "GET", "/invoices/{id}", { caseInsensitive: false }).map((match) => match.kind)).not.toContain("exact");
  });

  it("tries each base path on both sides", () => {
    const routes = table([["GET", "/v1/orders/{id}"], ["GET", "/charges"]]);
    expect(matchTemplate(routes, "GET", "/orders/{id}", { basePaths: ["/v1"] })[0]?.kind).toBe("exact");
    expect(matchTemplate(routes, "GET", "/v1/charges", { basePaths: ["/v1"] })[0]?.kind).toBe("exact");
    expect(matchTemplate(routes, "GET", "/api/v2/v1/orders/{id}", { basePaths: ["/api", "/api/v2"] })[0]?.kind).toBe("exact");
    // Without the base path declared the same pair is only near.
    expect(matchTemplate(routes, "GET", "/orders/{id}")).toEqual([{ kind: "near", value: "GET /v1/orders/{id}", template: "/v1/orders/{id}", differs: "prefix" }]);
  });

  it("treats declared verb synonyms as the same call and nothing else", () => {
    const routes = table([["PATCH", "/v1/items/{id}"]]);
    expect(matchTemplate(routes, "PUT", "/v1/items/{id}", { verbSynonyms: { PUT: ["PATCH"] } })[0]?.kind).toBe("exact");
    expect(matchTemplate(routes, "PATCH", "/v1/items/{id}", { verbSynonyms: { put: ["patch"] } })[0]?.kind).toBe("exact");
    expect(matchTemplate(routes, "PUT", "/v1/items/{id}")).toEqual([{ kind: "wrong-verb", value: "PATCH /v1/items/{id}", template: "/v1/items/{id}", allowed: ["PATCH"] }]);
  });

  it("reports wrong-verb once per template with every allowed verb", () => {
    const routes = table([["GET", "/v1/notes/{id}"], ["DELETE", "/v1/notes/{id}"], ["POST", "/v1/notes"]]);
    expect(matchTemplate(routes, "PUT", "/v1/notes/{noteId}")).toEqual([{ kind: "wrong-verb", value: "GET /v1/notes/{id}", template: "/v1/notes/{id}", allowed: ["DELETE", "GET"] }]);
    // A template that also takes the verb is not wrong-verb.
    expect(kinds(matchTemplate(routes, "GET", "/v1/notes/{x}"))).toEqual(["exact:GET /v1/notes/{id}"]);
  });

  it("finds near matches: a dropped leading static segment, or one static segment that differs", () => {
    const routes = table([["GET", "/api/v2/forms/{id}/submissions"], ["GET", "/user/forms"]]);
    expect(matchTemplate(routes, "GET", "/forms/{id}/submissions")).toEqual([{ kind: "near", value: "GET /api/v2/forms/{id}/submissions", template: "/api/v2/forms/{id}/submissions", differs: "prefix" }]);
    expect(matchTemplate(routes, "GET", "/user/form")).toEqual([{ kind: "near", value: "GET /user/forms", template: "/user/forms", differs: "one-segment" }]);
    // Three dropped segments, or two differing ones, are not near.
    expect(matchTemplate(routes, "GET", "/{id}/submissions")).toEqual([]);
    expect(matchTemplate(routes, "GET", "/users/form")).toEqual([]);
    // A near match needs the same verb.
    expect(matchTemplate(routes, "POST", "/user/form")).toEqual([]);
  });

  it("ranks exact, then hole-literal by fewest holes, then wrong-verb, then near, ties in table order", () => {
    const routes = table([
      ["GET", "/a/b/c"],
      ["GET", "/a/{x}/{y}"],
      ["GET", "/a/{x}/c"],
      ["POST", "/a/b/{z}"],
      ["GET", "/a/b/d"],
      ["GET", "/a/b/{w}"],
    ]);
    expect(kinds(matchTemplate(routes, "GET", "/a/b/{id}"))).toEqual([
      "exact:GET /a/b/{w}",
      "hole-literal:GET /a/b/c",
      "hole-literal:GET /a/{x}/{y}",
      "hole-literal:GET /a/b/d",
      "hole-literal:GET /a/{x}/c",
      "wrong-verb:POST /a/b/{z}",
    ]);
    const tie = table([["GET", "/x/{a}"], ["GET", "/x/{b}"]]);
    expect(kinds(matchTemplate(tie, "GET", "/x/{id}"))).toEqual(["exact:GET /x/{a}", "exact:GET /x/{b}"]);
  });

  it("ignores a query suffix and a trailing slash, and returns nothing when nothing fits", () => {
    const routes = table([["GET", "/v1/files"]]);
    expect(matchTemplate(routes, "GET", "/v1/files/?limit={limit}")[0]?.kind).toBe("exact");
    expect(matchTemplate(routes, "GET", "/v1/folders/{id}")).toEqual([]);
  });

  it("lists the static segments of a template in order, lower case", () => {
    expect(staticSegments("/v1/customers/{id}/cards")).toEqual(["v1", "customers", "cards"]);
    expect(staticSegments("/Invoices/:InvoiceID/pdf?x=1")).toEqual(["invoices", "pdf"]);
    expect(staticSegments("/{id}")).toEqual([]);
  });
});
