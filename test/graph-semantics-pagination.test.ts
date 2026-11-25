import { describe, expect, it } from "vitest";
import type { OperationKey } from "../src/match/key.js";
import type { JsonPointer } from "../src/source/pointers.js";
import type { Fact } from "../src/graph/types.js";
import { resolveUse } from "../src/graph/resolve.js";
import type { PaginationHint } from "../src/graph/hints.js";
import { paginationFor, type PaginationIndex } from "../src/graph/semantics/pagination.js";
import type {
  Field,
  HeaderDecl,
  OperationKind,
  OperationNode,
  ParamDecl,
  ResponseDecl,
  ResponseId,
  Scalar,
  ScalarUse,
  Shape,
  TypeDecl,
  TypeId,
  TypeRef,
} from "../src/graph/types.js";

/* A hand-built graph: decls in a map, the one resolver over it, one success response per operation. */

const P = "#/test" as JsonPointer;
const ref = (id: string, nullable = false): TypeRef => ({ id: id as TypeId, nullable, origin: P });
const scalar = (value: Scalar, extra: Partial<ScalarUse> = {}): ScalarUse => ({ scalar: value, nullable: false, origin: P, ...extra });
const str = (format?: string) => scalar({ kind: "string", ...(format ? { format } : {}) });
const int = () => scalar({ kind: "integer", format: "int32" });
const bool = () => scalar({ kind: "boolean" });
const unknown = () => scalar({ kind: "unknown" });
const fields = (record: Record<string, Field["type"]>): Field[] =>
  Object.entries(record).map(([wire, type]) => ({ wire, type, required: false, access: "readWrite", pointer: `#/test/${wire}` as JsonPointer }));

class Graph {
  readonly types = new Map<TypeId, TypeDecl>();
  readonly responses = new Map<ResponseId, ResponseDecl>();
  decl(id: string, shape: Shape): TypeRef {
    this.types.set(id as TypeId, { id: id as TypeId, origin: "inline", hint: { words: [] }, shape, nullable: false, pointer: P, structural: `sha256:${id}` });
    return ref(id);
  }
  object(id: string, record: Record<string, Field["type"]>): TypeRef {
    return this.decl(id, { kind: "object", fields: fields(record), extra: "open" });
  }
  array(id: string, items: Field["type"]): TypeRef {
    return this.decl(id, { kind: "array", items });
  }
  get index(): PaginationIndex {
    return {
      resolve: (use) => resolveUse((id) => this.types.get(id), use),
      response: (id) => {
        const found = this.responses.get(id);
        if (!found) throw new Error(`no response ${id}`);
        return found;
      },
    };
  }
  /** An operation answering `body` as application/json with `headers`. */
  op(options: { kind?: OperationKind; method?: "get" | "post" | "query"; params?: ParamDecl[]; body?: Field["type"]; headers?: HeaderDecl[] }): Omit<OperationNode, "pagination"> {
    const method = options.method ?? "get";
    const key = `${method.toUpperCase()} /things` as OperationKey;
    const response = `i:${key}#200` as ResponseId;
    this.responses.set(response, {
      id: response,
      headers: options.headers ?? [],
      content: options.body ? [{ mediaType: "application/json", kind: "json", type: options.body, pointer: P }] : [],
      pointer: P,
    });
    return {
      key,
      route: { method, path: "/things" },
      kind: { value: options.kind ?? "list", source: "inferred", confidence: "high", pointer: P },
      params: options.params ?? [],
      responses: [{ status: 200, response, pointer: P }],
      success: { status: 200, response, media: "json", empty: !options.body },
      errors: [],
      auth: { requirements: [], inherited: true },
      retry: { safe: true, idempotent: true },
      grouping: { tags: [] },
      pointer: P,
    };
  }
}

const query = (wire: string, extra: Partial<ParamDecl> = {}): ParamDecl => ({
  in: "query",
  wire,
  type: str(),
  required: false,
  style: { style: "form", explode: true },
  pointer: `#/paths/~1things/get/parameters/${wire}` as JsonPointer,
  ...extra,
});

describe("paginationFor: inference", () => {
  it("reads a declared Link header first", () => {
    const graph = new Graph();
    const body = graph.array("rows", graph.object("row", { id: str() }));
    const node = graph.op({ params: [query("page"), query("per_page")], body, headers: [{ wire: "Link", type: str(), required: false, pointer: "#/link" as JsonPointer }] });
    const fact = paginationFor(node, graph.index);
    expect(fact).toMatchObject({ source: "inferred", confidence: "high", pointer: "#/link" });
    expect(fact!.value).toEqual({ scheme: { kind: "linkHeader", rel: "next" }, itemsPath: [], limit: { in: "query", name: "per_page" } });
  });

  it("does not read a Link header as paging an object with no list field (GitHub declares it on its usage reads too)", () => {
    const graph = new Graph();
    const link = [{ wire: "Link", type: str(), required: false, pointer: "#/link" as JsonPointer }];
    const usage = graph.object("usage", { total_active_caches_count: int(), total_active_caches_size_in_bytes: int() });
    expect(paginationFor(graph.op({ body: usage, headers: link }), graph.index)).toBeUndefined();
    // The same header on an object that holds the rows still pages.
    const wrapped = graph.object("page", { items: graph.array("items", graph.object("item", { id: str() })) });
    expect(paginationFor(graph.op({ body: wrapped, headers: link }), graph.index)?.value.scheme).toEqual({ kind: "linkHeader", rel: "next" });
  });

  it("reads a next URL field typed as a URI", () => {
    const graph = new Graph();
    const body = graph.object("page", { count: int(), next: str("uri"), previous: str("uri"), results: graph.array("rows", graph.object("row", { id: str() })) });
    const fact = paginationFor(graph.op({ body }), graph.index);
    expect(fact).toMatchObject({ source: "inferred", confidence: "medium", pointer: "#/test/next" });
    expect(fact!.value).toEqual({ scheme: { kind: "nextUrl", nextPath: ["next"], sameOrigin: true }, itemsPath: ["results"] });
  });

  it("continues an after-style cursor through the last row's id when has_more is declared and no cursor field is", () => {
    const graph = new Graph();
    const body = graph.object("page", { object: str(), data: graph.array("rows", graph.object("row", { id: str() })), has_more: bool() });
    const fact = paginationFor(graph.op({ params: [query("limit"), query("starting_after")], body }), graph.index);
    expect(fact).toMatchObject({ source: "inferred", confidence: "medium", pointer: "#/paths/~1things/get/parameters/starting_after" });
    expect(fact!.value).toEqual({
      scheme: { kind: "afterId", in: { in: "query", name: "starting_after" }, idPath: ["data", "id"], hasMorePath: ["has_more"] },
      itemsPath: ["data"],
      limit: { in: "query", name: "limit" },
    });
  });

  it("reads a cursor field and the has-more boolean beside it as donePath", () => {
    const graph = new Graph();
    const meta = graph.object("meta", { pagination: graph.object("block", { next_cursor: str(), has_more: bool() }) });
    const body = graph.object("page", { data: graph.array("rows", graph.object("row", { id: str() })), meta });
    const fact = paginationFor(graph.op({ params: [query("cursor")], body }), graph.index);
    expect(fact).toMatchObject({ source: "inferred", confidence: "high" });
    expect(fact!.value).toEqual({
      scheme: { kind: "cursor", in: { in: "query", name: "cursor" }, nextPath: ["meta", "pagination", "next_cursor"], donePath: ["meta", "pagination", "has_more"] },
      itemsPath: ["data"],
    });
  });

  it("reads a page number with its terminal pair, and counts from the declared default", () => {
    const graph = new Graph();
    const body = graph.object("page", { items: graph.array("rows", graph.object("row", { id: str() })), page: int(), total_pages: int() });
    const fact = paginationFor(graph.op({ params: [query("page", { type: int(), default: 1 }), query("page_size")], body }), graph.index);
    expect(fact).toMatchObject({ source: "inferred", confidence: "medium" });
    expect(fact!.value).toEqual({
      scheme: { kind: "page", in: { in: "query", name: "page" }, start: 1, terminal: { currentPath: ["page"], totalPagesPath: ["total_pages"] } },
      itemsPath: ["items"],
      limit: { in: "query", name: "page_size" },
    });
  });

  it("reads a page number without a terminal as emptyPage with low confidence", () => {
    const graph = new Graph();
    const body = graph.array("rows", graph.object("row", { id: str() }));
    const fact = paginationFor(graph.op({ params: [query("page", { type: scalar({ kind: "integer", format: "int32" }, { default: 0 }) })], body }), graph.index);
    expect(fact).toMatchObject({ source: "inferred", confidence: "low" });
    expect(fact!.value).toEqual({ scheme: { kind: "page", in: { in: "query", name: "page" }, start: 0, terminal: "emptyPage" }, itemsPath: [] });
  });

  it("reads an offset with the total that counts the rows", () => {
    const graph = new Graph();
    const body = graph.object("page", { results: graph.array("rows", graph.object("row", { id: str() })), total: int() });
    const fact = paginationFor(graph.op({ params: [query("offset"), query("limit")], body }), graph.index);
    expect(fact!.value).toEqual({ scheme: { kind: "offset", in: { in: "query", name: "offset" }, totalPath: ["total"] }, itemsPath: ["results"], limit: { in: "query", name: "limit" } });
  });

  it("reads a cursor from a JSON request body when no query parameter continues the list", () => {
    const graph = new Graph();
    const request = graph.object("search", { cursor: str(), query: str() });
    const node = { ...graph.op({ method: "post", body: graph.object("page", { data: graph.array("rows", graph.object("row", { id: str() })), next_cursor: str() }) }),
      body: { required: true, media: [{ mediaType: "application/json", kind: "json" as const, type: request, pointer: P }], chosen: 0, encoding: "json" as const } };
    expect(paginationFor(node, graph.index)?.value.scheme).toEqual({ kind: "cursor", in: { in: "body", name: "cursor" }, nextPath: ["next_cursor"] });
  });

  it("keeps a cursor input with no field to read as a low-confidence cursor whose nextPath is []", () => {
    const graph = new Graph();
    const body = graph.object("p", { data: graph.array("rows", graph.object("row", { id: str() })), next: str() });
    const fact = paginationFor(graph.op({ params: [query("page"), query("cursor")], body }), graph.index);
    expect(fact).toMatchObject({ source: "inferred", confidence: "low" });
    expect(fact!.value).toEqual({ scheme: { kind: "cursor", in: { in: "query", name: "cursor" }, nextPath: [] }, itemsPath: ["data"] });
  });

  it("states nothing on an operation that is not a list, a page with nowhere for rows, or a list with no continuation input", () => {
    const graph = new Graph();
    const rows = graph.array("rows", graph.object("row", { id: str() }));
    expect(paginationFor(graph.op({ kind: "get", params: [query("page")], body: rows }), graph.index)).toBeUndefined();
    expect(paginationFor(graph.op({ kind: "action", method: "query", params: [query("cursor")], body: graph.object("p", { data: rows, next_cursor: str() }) }), graph.index)).toBeUndefined();
    expect(paginationFor(graph.op({ params: [query("offset")], body: graph.object("bare", {}) }), graph.index)).toBeUndefined();
    expect(paginationFor(graph.op({ params: [query("limit")], body: rows }), graph.index)).toBeUndefined();
  });

  it("finds the rows of a page through a nullable union and in the sole untyped field", () => {
    const graph = new Graph();
    const wrapped = graph.decl("maybeRows", { kind: "union", mode: "anyOf", variants: [graph.array("rows", graph.object("row", { id: str() })), scalar({ kind: "null" })] });
    expect(paginationFor(graph.op({ params: [query("offset")], body: graph.object("p", { Items: wrapped, NextToken: str() }) }), graph.index)?.value.itemsPath).toEqual(["Items"]);
    expect(paginationFor(graph.op({ params: [query("offset")], body: graph.object("envelope", { content: unknown(), limit: int() }) }), graph.index)?.value.itemsPath).toEqual(["content"]);
  });
});

describe("paginationFor: owner hints", () => {
  const polarHint: Fact<PaginationHint> = {
    value: { scheme: { kind: "page", in: { in: "query", name: "page" }, start: 1, terminal: { totalPagesPath: ["pagination", "max_page"] } }, itemsPath: ["items"], limit: { in: "query", name: "limit" } },
    source: "owner-hint",
    confidence: "high",
    pointer: "#/paths/~1v1~1things/get/x-speakeasy-pagination" as JsonPointer,
  };

  it("returns a Polar-style declared terminal ahead of inference", () => {
    const graph = new Graph();
    const body = graph.object("ListResource", { items: graph.array("rows", graph.object("row", { id: str() })), pagination: graph.object("Pagination", { total_count: int(), max_page: int() }) });
    const fact = paginationFor(graph.op({ params: [query("page", { type: int(), default: 1 }), query("limit")], body }), graph.index, polarHint);
    expect(fact).toEqual(polarHint);
  });

  it("completes a hint from the operation: items from the success shape, a header slot, a zero-based page", () => {
    const graph = new Graph();
    const body = graph.object("p", { data: graph.array("rows", graph.object("row", { id: str() })) });
    const hint: Fact<PaginationHint> = { ...polarHint, value: { scheme: { kind: "page", in: { in: "query", name: "page" }, start: 1, terminal: "emptyPage" }, limit: { in: "query", name: "X-Limit" } } };
    const node = graph.op({ kind: "action", method: "post", body, params: [query("page", { default: 0 }), { ...query("X-Limit"), in: "header" }] });
    const fact = paginationFor(node, graph.index, hint);
    expect(fact).toMatchObject({ source: "owner-hint", pointer: polarHint.pointer });
    expect(fact!.value).toEqual({ scheme: { kind: "page", in: { in: "query", name: "page" }, start: 0, terminal: "emptyPage" }, itemsPath: ["data"], limit: { in: "header", name: "X-Limit" } });
  });

  it("completes a Fern cursor hint that names no page size with the one inference reads", () => {
    const graph = new Graph();
    const body = graph.object("p", { result: graph.array("rows", graph.object("row", { id: str() })), result_info: graph.object("info", { next_page_token: str() }) });
    const hint: Fact<PaginationHint> = { ...polarHint, value: { scheme: { kind: "cursor", in: { in: "query", name: "page_token" }, nextPath: ["result_info", "next_page_token"] }, itemsPath: ["result"] } };
    const fact = paginationFor(graph.op({ params: [query("page_token"), query("per_page")], body }), graph.index, hint);
    expect(fact!.value.limit).toEqual({ in: "query", name: "per_page" });
    expect(paginationFor(graph.op({ params: [query("page_token"), query("per_page")], body }), graph.index)!.value.scheme).toMatchObject({ kind: "cursor", nextPath: [] });
  });
});
