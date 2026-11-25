import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ContractRefused, contractOf, openContract, SIDE_EFFECT_WORDS } from "../src/contract/doc.js";
import { evalRuntimeExpression } from "../src/contract/links.js";
import { decodeBody, decodeParam, encodeBody, encodeParam, queryText, undeclaredQueryKeys } from "../src/contract/params.js";
import { pickResponse } from "../src/contract/responses.js";
import { placementsOf, readSecurity } from "../src/contract/security.js";
import type { ContractOperation, SchemaIssue } from "../src/contract/types.js";
import { openApi } from "../src/graph/lower.js";
import type { Exchange, WireRequest, WireResponse } from "../src/wirekit/exchange.js";

const SHOP = "test/fixtures/contract/shop.yaml";
const contract = openContract(SHOP);
const op = (key: string): ContractOperation => contract.operation(key as `${string} ${string}`)!;

function request(parts: Partial<WireRequest> & { json?: unknown }): WireRequest {
  const { json, ...rest } = parts;
  const body = json === undefined ? "" : JSON.stringify(json);
  return {
    method: "GET", path: "/", query: "", httpVersion: "1.1",
    headers: json === undefined ? [] : [["content-type", "application/json"]],
    bodyBase64: Buffer.from(body).toString("base64"), bodyBytes: Buffer.byteLength(body),
    ...rest,
  };
}

describe("openContract", () => {
  it("refuses GraphQL, a document that is not OpenAPI, and a document with no operation", () => {
    const refusal = (run: () => unknown): string => {
      try {
        run();
      } catch (error) {
        return error instanceof ContractRefused ? error.reason : `threw ${String(error)}`;
      }
      return "no throw";
    };
    expect(refusal(() => openContract("examples/linear/schema.graphql"))).toBe("graphql");
    const graphql = openApi("examples/linear/schema.graphql");
    expect(refusal(() => contractOf(graphql.doc, graphql.graph, graphql.index))).toBe("graphql");
    expect(refusal(() => openContract("test/fixtures/contract/empty.yaml"))).toBe("no-operations");
    expect(refusal(() => openContract("test/fixtures/contract/not-openapi.yaml"))).toBe("not-openapi");
  });

  it("does not turn a missing file into a verdict about the document", () => {
    expect(() => openContract("test/fixtures/contract/does-not-exist.yaml")).toThrow();
    try {
      openContract("test/fixtures/contract/does-not-exist.yaml");
    } catch (error) {
      expect(error).not.toBeInstanceOf(ContractRefused);
    }
  });

  it("lists keys in document order and builds each operation once, on first access", () => {
    const fresh = openContract(SHOP);
    expect(fresh.keys()).toEqual([
      "GET /orders", "POST /orders", "GET /orders/{id}", "PUT /orders/{id}", "DELETE /orders/{id}",
      "GET /orders/{id}/items", "GET /orders/{id}/export", "GET /reports/{name}", "GET /status",
    ]);
    expect(fresh.stats()).toEqual({ operationsBuilt: 0, validatorsCompiled: 0, compileMs: 0 });
    const first = fresh.operation("GET /orders");
    expect(fresh.operation("GET /orders")).toBe(first);
    expect(fresh.stats().operationsBuilt).toBe(1);
    expect(fresh.stats().validatorsCompiled).toBe(0);
    expect(fresh.operation("GET /nope")).toBeUndefined();
    expect(fresh.digest).toBe(fresh.doc.digest);
    expect(fresh.dialect).toBe("openapi3.0");
  });

  it("routes a request path with or without the server's base path", () => {
    expect(contract.basePaths).toEqual(["/api/v1"]);
    expect(contract.route("GET", "/api/v1/orders/o%2F1?expand=x")).toMatchObject({ kind: "match", value: "GET /orders/{id}", params: { id: "o/1" } });
    expect(contract.route("get", "/orders/o1/items")).toMatchObject({ kind: "match", value: "GET /orders/{id}/items" });
    expect(contract.route("PATCH", "/orders/o1")).toMatchObject({ kind: "wrong-method", allowed: ["DELETE", "GET", "PUT"] });
    expect(contract.route("GET", "/nothing/here")).toEqual({ kind: "none" });
  });

  it("classes safety by method, by a side-effect word, and by configuration", () => {
    const safety = Object.fromEntries(contract.keys().map((key) => [key, op(key).safety]));
    expect(safety).toEqual({
      "GET /orders": "safe",
      "POST /orders": "unsafe",
      "GET /orders/{id}": "safe",
      "PUT /orders/{id}": "idempotent",
      "DELETE /orders/{id}": "destructive",
      "GET /orders/{id}/items": "safe",
      // "export" is the last literal segment.
      "GET /orders/{id}/export": "unsafe",
      "GET /reports/{name}": "safe",
      "GET /status": "safe",
    });
    expect([...SIDE_EFFECT_WORDS].sort()).toEqual(["cancel", "execute", "export", "retry", "run", "send", "sync", "trigger"]);
    const configured = openContract(SHOP, { sideEffectGets: ["readStatus", "GET /reports/{name}"] });
    expect(configured.operation("GET /status")!.safety).toBe("unsafe");
    expect(configured.operation("GET /reports/{name}")!.safety).toBe("unsafe");
    expect(configured.operation("GET /orders")!.safety).toBe("safe");
  });

  it("reads parameters: schema pointer from the fact, content parameters, and a path name the document never declares", () => {
    const list = op("GET /orders");
    expect(list.params.map((item) => [item.decl.wire, item.schema.pointer, item.contentMediaType])).toEqual([
      ["filter", "#/paths/~1orders/get/parameters/0/schema", undefined],
      ["limit", "#/paths/~1orders/get/parameters/1/schema", undefined],
      ["ids", "#/paths/~1orders/get/parameters/2/schema", undefined],
      ["q", "#/paths/~1orders/get/parameters/3/content/application~1json/schema", "application/json"],
      ["X-Trace", "#/components/parameters/Trace/schema", undefined],
    ]);
    const name = op("GET /reports/{name}").params[0]!;
    expect(name.decl).toMatchObject({ in: "path", wire: "name" });
    expect(name.schema.node()).toEqual({ type: "string" });
    expect(name.schema.validate("q3", "request")).toEqual([]);
    expect(name.schema.validate(3, "request")).toMatchObject([{ keyword: "type", schemaPointer: "#/paths/~1reports~1{name}" }]);
  });

  it("reads bodies: one media per declared type, encoding from the raw media object", () => {
    const create = op("POST /orders");
    expect(create.body!.required).toBe(true);
    expect(create.body!.media.map((media) => [media.mediaType, media.kind, media.encoding])).toEqual([
      ["application/json", "json", undefined],
      ["application/x-www-form-urlencoded", "form", { tags: { style: "form", explode: false } }],
      ["multipart/form-data", "multipart", { receipt: { contentType: "application/pdf" } }],
    ]);
    expect(op("GET /orders").body).toBeUndefined();
  });

  it("reads responses: status from the use, a referenced response, headers and links", () => {
    const get = op("GET /orders/{id}");
    expect(get.responses.map((response) => [response.status, response.pointer, response.usePointer])).toEqual([
      [200, "#/paths/~1orders~1{id}/get/responses/200", "#/paths/~1orders~1{id}/get/responses/200"],
      [404, "#/components/responses/NotFound", "#/paths/~1orders~1{id}/get/responses/404"],
    ]);
    const listed = op("GET /orders").responses[0]!;
    expect(listed.headers.map((header) => [header.wire, header.required, header.schema?.pointer])).toEqual([["X-Rate-Limit", true, "#/components/headers/RateLimit/schema"]]);
    expect(op("POST /orders").responses[0]!.links).toEqual([
      { name: "self", target: "GET /orders/{id}", parameters: { id: "$response.body#/id" }, pointer: "#/paths/~1orders/post/responses/201/links/self" },
      { name: "items", target: "GET /orders/{id}/items", parameters: { id: "$response.body#/id" }, pointer: "#/paths/~1orders/post/responses/201/links/items" },
    ]);
  });

  it("keeps a declared example that fails its own schema out of the examples and reports it", () => {
    const create = op("POST /orders");
    expect(create.body!.media[0]!.examples).toEqual([{ total: 1200, currency: "usd", secret: "s3" }]);
    const issues = contract.exampleIssues("POST /orders");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      operation: "POST /orders", where: "request-body", name: "application/json", pointer: "#/paths/~1orders/post/requestBody/content/application~1json",
      example: { total: "1200", currency: "usd", secret: "s3" },
      issues: [{ keyword: "type", instancePath: "/total", schemaPointer: "#/components/schemas/Order/properties/total/type" }],
    });
    const limit = op("GET /orders").params.find((item) => item.decl.wire === "limit")!;
    expect(limit.decl.examples).toEqual([500]);
    expect(limit.examples).toEqual([]);
    expect(contract.exampleIssues("GET /orders")).toMatchObject([{ where: "param", name: "limit", example: 500, issues: [{ keyword: "maximum" }] }]);
    expect(contract.exampleIssues("GET /status")).toEqual([]);
  });
});

describe("security", () => {
  it("maps each operation's requirement onto the declared schemes", () => {
    const ids = (key: string): string[][] => op(key).security.map((alternative) => alternative.schemes.map((scheme) => `${scheme.id}:${scheme.decl.kind}`).sort()).sort();
    expect(ids("GET /orders")).toEqual([["bearer:bearer"]]);
    expect(ids("POST /orders")).toEqual([["bearer:bearer", "tenant:apiKey"], ["key:apiKey"]]);
    expect(ids("GET /orders/{id}/items")).toEqual([]);
  });

  it("says where each scheme's credential goes", () => {
    const both = op("POST /orders").security.find((alternative) => alternative.schemes.length === 2)!;
    expect(placementsOf(both).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { in: "header", name: "authorization", scheme: "bearer" },
      { in: "query", name: "tenant" },
    ]);
  });

  it("reads a request: satisfied, missing, and sent in the wrong place", () => {
    const create = op("POST /orders");
    expect(readSecurity(create, request({ headers: [["x-api-key", "k"]] }))).toMatchObject({ satisfied: true, found: [{ in: "header", name: "X-Api-Key" }] });
    expect(readSecurity(create, request({ headers: [["authorization", "Bearer t"]], query: "tenant=acme" }))).toMatchObject({ satisfied: true });
    expect(readSecurity(create, request({}))).toEqual({ satisfied: false, missing: [{ in: "header", name: "X-Api-Key" }], misplaced: [] });
    expect(readSecurity(create, request({ query: "x-api-key=k" }))).toEqual({
      satisfied: false, missing: [], misplaced: [{ expected: { in: "header", name: "X-Api-Key" }, found: { in: "query", name: "x-api-key" } }],
    });
    const list = op("GET /orders");
    expect(readSecurity(list, request({ headers: [["authorization", "Basic dTpw"]] }))).toEqual({
      satisfied: false, missing: [], misplaced: [{ expected: { in: "header", name: "authorization", scheme: "bearer" }, found: { in: "header", name: "authorization", scheme: "basic" } }],
    });
    expect(readSecurity(list, request({ headers: [["authorization", "t0ken"]] }))).toMatchObject({ satisfied: false, misplaced: [{ found: { in: "header", name: "authorization" } }] });
    expect(readSecurity(op("GET /orders/{id}/items"), request({}))).toEqual({ satisfied: true, alternative: { schemes: [] }, found: [] });
  });
});

describe("pickResponse", () => {
  it("exact, then range, then default, then none", () => {
    const list = op("GET /orders");
    expect(pickResponse(list, 200)).toMatchObject({ via: "exact", response: { status: 200 } });
    expect(pickResponse(list, 422)).toMatchObject({ via: "range", response: { status: "4XX" } });
    expect(pickResponse(list, 500)).toEqual({ via: "none" });
    const create = op("POST /orders");
    expect(pickResponse(create, 201).via).toBe("exact");
    expect(pickResponse(create, 500)).toMatchObject({ via: "default", response: { status: "default" } });
  });
});

describe("evalRuntimeExpression", () => {
  const response: WireResponse = { status: 201, headers: [["location", "/orders/o9"], ["content-type", "application/json"]], bodyBase64: Buffer.from('{"id":"o9","lines":[{"sku":"a/b"}]}').toString("base64"), bodyBytes: 34 };
  const exchange: Exchange = {
    seq: 0, attempt: 0, stepIndex: 0, clientAborted: false, startedMs: 0, durationMs: 1, response,
    request: request({ method: "POST", path: "/orders/o1", query: "expand=lines&q=a+b", headers: [["content-type", "application/json"], ["x-trace", "7"]], json: { total: 5, meta: { source: "web" } } }),
  };
  const value = (expression: string): unknown => {
    const found = evalRuntimeExpression(expression, exchange, { id: "o1" });
    return found.ok ? found.value : `FAIL ${found.reason}`;
  };

  it("reads the response and the request", () => {
    expect(value("$response.body#/id")).toBe("o9");
    expect(value("$response.body#/lines/0/sku")).toBe("a/b");
    expect(value("$response.body")).toEqual({ id: "o9", lines: [{ sku: "a/b" }] });
    expect(value("$response.header.Location")).toBe("/orders/o9");
    expect(value("$request.path.id")).toBe("o1");
    expect(value("$request.query.q")).toBe("a b");
    expect(value("$request.header.X-Trace")).toBe("7");
    expect(value("$request.body#/meta/source")).toBe("web");
    expect(value("$statusCode")).toBe(201);
    expect(value("$method")).toBe("POST");
    expect(value("$url")).toBe("/orders/o1?expand=lines&q=a+b");
  });

  it("reads a constant and a template", () => {
    expect(value("fixed")).toBe("fixed");
    expect(value("/orders/{$response.body#/id}/items")).toBe("/orders/o9/items");
  });

  it("says what is not there", () => {
    expect(value("$response.body#/missing")).toMatch(/^FAIL /);
    expect(value("$response.header.ETag")).toMatch(/^FAIL /);
    expect(value("$request.path.other")).toMatch(/^FAIL /);
    expect(value("$nonsense")).toMatch(/^FAIL /);
    expect(value("/orders/{$response.body#/missing}")).toMatch(/^FAIL /);
    const { response: _dropped, ...silent } = exchange;
    expect(evalRuntimeExpression("$response.body#/id", silent, {})).toMatchObject({ ok: false });
  });
});

/**
 * The eight planted request faults of exemplar-contract-testing.md 2.1 (DESIGN 4.4), on this
 * fixture: what the contract hands the request judge for each, and nothing for the control.
 */
describe("the eight request faults, at the contract", () => {
  const create = op("POST /orders");
  const list = op("GET /orders");
  const good = { total: 1200, currency: "usd", secret: "s3" };

  const bodyIssues = (json: unknown): SchemaIssue[] => {
    const decoded = decodeBody(create.body!.media, request({ method: "POST", path: "/orders", json }));
    if (!decoded.ok) throw new Error(decoded.detail);
    return decoded.media.schema!.validate(decoded.value, "request");
  };
  const queryIssues = (query: string): string[] => {
    const seen = request({ path: "/orders", query });
    const out: string[] = [];
    for (const item of list.params.filter((entry) => entry.decl.in === "query")) {
      const decoded = decodeParam(item, seen, {});
      if (!decoded.ok) out.push(`${item.decl.wire}: ${decoded.reason}`);
      else if (!decoded.present) {
        if (item.decl.required) out.push(`${item.decl.wire}: missing`);
      } else out.push(...item.schema.validate(decoded.value, "request").map((issue) => `${item.decl.wire}: ${issue.keyword}`));
    }
    out.push(...undeclaredQueryKeys(list.params, seen).map((name) => `${name}: undeclared`));
    return out;
  };

  it("control: a correct request raises nothing", () => {
    expect(bodyIssues(good)).toEqual([]);
    expect(queryIssues("filter[status]=open&limit=10&ids=1,2")).toEqual([]);
  });
  it("1 an integer sent as a string", () => expect(bodyIssues({ ...good, total: "1200" })).toMatchObject([{ keyword: "type", instancePath: "/total" }]));
  it("2 a value outside an enum", () => expect(bodyIssues({ ...good, currency: "gbp" })).toMatchObject([{ keyword: "enum", instancePath: "/currency" }]));
  it("3 an unknown field under additionalProperties: false", () => expect(bodyIssues({ ...good, colour: "red" })).toMatchObject([{ keyword: "additionalProperties", params: { additionalProperty: "colour" } }]));
  it("4 a string above maxLength", () => expect(bodyIssues({ ...good, note: "far too long" })).toMatchObject([{ keyword: "maxLength", instancePath: "/note" }]));
  it("5 [object Object] for a deepObject query", () => expect(queryIssues("filter=%5Bobject+Object%5D&limit=10")).toEqual(["filter: style"]));
  it("6 a non-integer query value", () => expect(queryIssues("filter[status]=open&limit=ten")).toEqual(["limit: type"]));
  it("7 an undeclared query key", () => expect(queryIssues("filter[status]=open&page=2")).toEqual(["page: undeclared"]));
  it("8 a missing required field", () => expect(bodyIssues({ currency: "usd", secret: "s3" })).toMatchObject([{ keyword: "required", params: { missingProperty: "total" } }]));
});

describe("the contract's own parameters and bodies round-trip", () => {
  it("encodes and decodes each query parameter of an operation by its declared style", () => {
    const list = op("GET /orders");
    const values: Record<string, unknown> = { filter: { status: "open" }, limit: 10, ids: [1, 2, 3], q: { term: "red shoes" } };
    const rows = list.params.flatMap((item) => encodeParam(item, values[item.decl.wire]).query ?? []);
    expect(queryText(rows)).toBe("filter[status]=open&limit=10&ids=1,2,3&q=%7B%22term%22%3A%22red%20shoes%22%7D");
    const seen = request({ path: "/orders", query: queryText(rows), headers: [["x-trace", "1,2"]] });
    for (const item of list.params) {
      const expected = item.decl.wire === "X-Trace" ? [1, 2] : values[item.decl.wire];
      expect(decodeParam(item, seen, {})).toEqual({ ok: true, present: true, value: expected });
    }
  });

  it("reads a form body by the schema behind a $ref", () => {
    const form = op("POST /orders").body!.media[1]!;
    const encoded = encodeBody(form, { total: 5, currency: "usd", tags: ["a", "b"], discount: { amount: 2 } });
    expect(Buffer.from(encoded.bytes).toString("utf8")).toBe("total=5&currency=usd&tags=a,b&discount[amount]=2");
    const seen = request({ method: "POST", headers: [["content-type", encoded.contentType]], bodyBase64: Buffer.from(encoded.bytes).toString("base64"), bodyBytes: encoded.bytes.length });
    expect(decodeBody(op("POST /orders").body!.media, seen)).toMatchObject({ ok: true, media: form, value: { total: 5, currency: "usd", tags: ["a", "b"], discount: { amount: 2 } } });
  });
});

describe("import rules of src/contract", () => {
  const dir = "src/contract";
  const files = readdirSync(dir).filter((name) => name.endsWith(".ts"));
  const imports = (file: string): string[] => [...readFileSync(join(dir, file), "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((found) => found[1]!);

  it("has the seven files of DESIGN section 1, and marks.ts (the 599 and stand-in marks, one copy below targets and judge)", () => {
    expect(files.sort()).toEqual(["doc.ts", "links.ts", "marks.ts", "params.ts", "responses.ts", "security.ts", "types.ts", "validators.ts"]);
  });

  it("only validators.ts imports ajv", () => {
    const users = files.filter((file) => imports(file).some((specifier) => specifier === "ajv" || specifier.startsWith("ajv/") || specifier.startsWith("ajv-")));
    expect(users).toEqual(["validators.ts"]);
  });

  it("imports nothing from src/client, src/legacy-emit or src/ir.ts, and only files that exist", () => {
    for (const file of files) {
      for (const specifier of imports(file)) {
        expect(`${file}: ${specifier}`).not.toMatch(/\/client\/|\/legacy-emit\/|\.\.\/ir\.js$/);
        if (specifier.startsWith(".")) expect(existsSync(join(dir, specifier.replace(/\.js$/, ".ts"))), `${file}: ${specifier}`).toBe(true);
      }
    }
  });
});
