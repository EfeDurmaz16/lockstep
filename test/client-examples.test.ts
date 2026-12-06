// exampleValues (design-pr3 3.10, cut C11): one value set per operation, from the spec's examples, then its
// defaults, then values synthesized from the type. The graph is written by hand so it carries the examples,
// defaults, formats and patterns a v1 IR drops. No HTTP.
import { describe, expect, it } from "vitest";
import { indexGraph } from "../src/graph/index.js";
import type { ApiGraph, Field, MediaBody, OperationNode, ParamDecl, ResponseDecl, ResponseId, Shape, TypeDecl, TypeId, Use } from "../src/graph/types.js";
import { exampleValues } from "../src/client/examples.js";
import { EXAMPLE_TIMESTAMP, EXAMPLE_UUID } from "../src/example-synth.js";
import { literalGraph } from "./support/graph-literal.js";

const P = "#/test" as const;

function ref(id: string): Use {
  return { id: id as TypeId, nullable: false, origin: P };
}
function str(extra: Partial<{ format: string; pattern: string; examples: unknown[]; default: unknown }> = {}): Use {
  return {
    scalar: { kind: "string", ...(extra.format ? { format: extra.format } : {}), ...(extra.pattern ? { constraints: { pattern: extra.pattern } } : {}) },
    nullable: false,
    origin: P,
    ...(extra.examples ? { examples: extra.examples as never } : {}),
    ...(extra.default !== undefined ? { default: extra.default as never } : {}),
  };
}
function int(minimum?: number): Use {
  return { scalar: { kind: "integer", format: "int32", ...(minimum !== undefined ? { constraints: { minimum } } : {}) }, nullable: false, origin: P };
}
function num(minimum: number, format?: string): Use {
  return { scalar: { kind: "number", ...(format ? { format } : {}), constraints: { minimum } }, nullable: false, origin: P };
}
function field(wire: string, type: Use, required: boolean, extra: Partial<Field> = {}): Field {
  return { wire, type, required, access: "readWrite", pointer: P, ...extra };
}
function decl(id: string, shape: Shape): TypeDecl {
  return { id: id as TypeId, origin: "component", hint: { authored: id.slice(2), words: [] }, shape, nullable: false, pointer: P, structural: "sha256:0" };
}
function param(location: ParamDecl["in"], wire: string, type: Use, required: boolean, extra: Partial<ParamDecl> = {}): ParamDecl {
  return { in: location, wire, type, required, style: { style: location === "query" || location === "cookie" ? "form" : "simple", explode: location === "query" }, pointer: P, ...extra };
}
function json(type: Use, examples?: unknown[]): MediaBody {
  return { mediaType: "application/json", kind: "json", type, pointer: P, ...(examples ? { examples: examples as never } : {}) };
}

/** A graph with the shapes the examples read: components, one operation per case, and one success with an example. */
function graph(): ApiGraph {
  const base = literalGraph({
    title: "Examples API",
    operations: [
      { method: "post", path: "/widgets", operationId: "createWidget" },
      { method: "post", path: "/widgets/import", operationId: "importWidgets" },
      { method: "get", path: "/widgets/{widget_id}", operationId: "getWidget" },
      { method: "get", path: "/things/{id}", operationId: "getThing" },
      { method: "get", path: "/items", operationId: "listItems" },
      { method: "get", path: "/scores", operationId: "listScores" },
      { method: "patch", path: "/inboxes/{id}", operationId: "updateInbox" },
      { method: "post", path: "/notes", operationId: "createNote" },
      { method: "post", path: "/runs/{id}/rerun", operationId: "rerunRun" },
      { method: "post", path: "/runs/{id}/cancel", operationId: "cancelRun" },
      { method: "post", path: "/keys", operationId: "addKey" },
    ],
  });
  const types = new Map<TypeId, TypeDecl>([
    ["c:Color" as TypeId, decl("c:Color", { kind: "enum", base: "string", values: ["red", "blue"], open: false })],
    ["c:WidgetInput" as TypeId, decl("c:WidgetInput", {
      kind: "object",
      extra: "closed",
      fields: [
        field("id", str(), true, { access: "readOnly" }),
        field("name", str(), true, { examples: ["Sprocket"] }),
        field("color", ref("c:Color"), true),
        field("size", int(), true, { default: 3 }),
        field("sku", str({ pattern: "^SKU-[0-9]{3}$" }), true),
        field("made_at", str({ format: "date-time" }), true),
        field("note", str(), false),
      ],
    })],
    ["c:InboxPatch" as TypeId, decl("c:InboxPatch", {
      kind: "object",
      extra: "closed",
      fields: [field("name", str(), false), field("from_name", str(), false)],
      requiredOneOf: [["name"], ["from_name"]],
    })],
    ["c:Note" as TypeId, decl("c:Note", { kind: "object", extra: "closed", fields: [field("text", str(), false)] })],
    ["c:Ids" as TypeId, decl("c:Ids", { kind: "array", items: int() })],
    ["c:KeyInput" as TypeId, decl("c:KeyInput", {
      kind: "object",
      extra: "closed",
      fields: [
        field("title", str(), false),
        field("key", str({ pattern: "^ssh-(rsa|ed25519) " }), true),
        field("repository_ids", ref("c:Ids"), false),
        field("color", ref("c:Color"), false),
        field("enabled", { scalar: { kind: "boolean" }, nullable: false, origin: P }, false),
      ],
    })],
  ]);
  const success: ResponseDecl = { id: "i:GET /things/{id}#200" as ResponseId, headers: [], content: [json(str(), [{ id: "thing_9", name: "Thing" }])], pointer: P };
  const edits: Record<string, (node: OperationNode) => OperationNode> = {
    "POST /widgets": (node) => ({ ...node, body: { required: true, media: [json(ref("c:WidgetInput"))], chosen: 0 } }),
    "POST /widgets/import": (node) => ({ ...node, body: { required: true, media: [json(ref("c:WidgetInput"), [{ name: "From the spec", color: "blue" }])], chosen: 0 } }),
    "GET /widgets/{widget_id}": (node) => ({ ...node, params: [param("path", "widget_id", str(), true)] }),
    "GET /things/{id}": (node) => ({
      ...node,
      params: [param("path", "id", str(), true, { examples: ["thing_9"] })],
      responses: [{ status: 200, response: success.id, pointer: P }],
      success: { status: 200, response: success.id, media: "json", empty: false },
    }),
    "GET /items": (node) => ({
      ...node,
      params: [
        param("query", "limit", int(5), true),
        param("query", "trace", str({ format: "uuid" }), true),
        param("query", "page", int(), false),
        param("header", "X-Api-Version", str(), true, { default: "2024-01" }),
        param("header", "Authorization", str(), true),
      ],
    }),
    "PATCH /inboxes/{id}": (node) => ({ ...node, params: [param("path", "id", str(), true)], body: { required: false, media: [json(ref("c:InboxPatch"))], chosen: 0 } }),
    "POST /notes": (node) => ({ ...node, body: { required: false, media: [json(ref("c:Note"))], chosen: 0 } }),
    // GitHub's re-run calls: an optional body whose only example is null.
    "POST /runs/{id}/rerun": (node) => ({ ...node, params: [param("path", "id", int(), true)], body: { required: false, media: [json(ref("c:Note"), [null])], chosen: 0 } }),
    "POST /runs/{id}/cancel": (node) => ({ ...node, params: [param("path", "id", int(), true)], body: { required: true, media: [json(ref("c:Note"), [null])], chosen: 0 } }),
    // GitHub's SSH key calls: the example's key is the title's text, and its repository ids are strings.
    "POST /keys": (node) => ({
      ...node,
      body: { required: true, media: [json(ref("c:KeyInput"), [{ title: "ssh-rsa AAAAB3", key: "2Sg8iYjAxx", repository_ids: ["1296269", "1296280"], color: "green", enabled: "true", extra: "kept" }])], chosen: 0 },
    }),
    "GET /scores": (node) => ({
      ...node,
      params: [param("query", "rank", num(0.5, "int32"), true), param("query", "ratio", num(0.5), true)],
    }),
  };
  const operations = new Map([...base.operations].map(([key, node]) => [key, edits[key]?.(node) ?? node] as const));
  return { ...base, types, operations, responses: { byId: new Map([[success.id, success]]) } };
}

describe("exampleValues", () => {
  const api = graph();
  const index = indexGraph(api);
  const values = (key: string) => exampleValues(api.operations.get(key as never)!, index);

  it("takes a spec example on the parameter and on the success body", () => {
    const thing = values("GET /things/{id}");
    expect(thing.path).toEqual({ id: "thing_9" });
    expect(thing.response).toEqual({ id: "thing_9", name: "Thing" });
    expect(thing.source).toBe("spec-example");
  });

  it("takes the media type's example for the whole body over anything synthesized", () => {
    const imported = values("POST /widgets/import");
    expect(imported.body).toEqual({ name: "From the spec", color: "blue" });
    expect(imported.source).toBe("spec-example");
  });

  it("fills the first set of fields an object needs one of, and leaves out an optional body with nothing in it", () => {
    expect(values("PATCH /inboxes/{id}").body).toEqual({ name: "example name" });
    expect(values("POST /notes").body).toBeUndefined();
  });

  it("leaves out an optional body whose spec example is null, and keeps a required one as the spec gives it", () => {
    expect("body" in values("POST /runs/{id}/rerun")).toBe(false);
    expect(values("POST /runs/{id}/cancel").body).toBeNull();
  });

  it("makes each value of a spec example its schema refuses one it holds, and keeps the rest as the spec gives it", () => {
    const set = values("POST /keys");
    expect(set.body).toEqual({ title: "ssh-rsa AAAAB3", key: "ssh-rsa ", repository_ids: [1296269, 1296280], color: "red", enabled: true, extra: "kept" });
    expect(set.source).toBe("synth");
    // An example the schema holds is the spec's, untouched.
    expect(values("POST /widgets/import")).toMatchObject({ source: "spec-example", body: { name: "From the spec", color: "blue" } });
  });

  it("builds a body from field examples, defaults and the type, skipping read-only and optional fields", () => {
    const created = values("POST /widgets");
    expect(created.body).toEqual({ name: "Sprocket", color: "red", size: 3, sku: "SKU-111", made_at: EXAMPLE_TIMESTAMP });
    expect(created.source).toBe("synth");
  });

  it("synthesizes a path value from the parameter name", () => {
    expect(values("GET /widgets/{widget_id}").path).toEqual({ widget_id: "widget_123" });
  });

  it("fills required query and header values only, from bounds, formats and defaults, and leaves the credential to the client", () => {
    const items = values("GET /items");
    expect(items.query).toEqual({ limit: 5, trace: EXAMPLE_UUID });
    expect(items.headers).toEqual({ "X-Api-Version": "2024-01" });
    expect(items.source).toBe("synth");
  });

  it("gives a number written with an integer format a whole value, and a plain number its bound", () => {
    expect(values("GET /scores").query).toEqual({ rank: 1, ratio: 0.5 });
  });

  it("is deterministic and frozen", () => {
    expect(JSON.stringify(values("POST /widgets"))).toBe(JSON.stringify(values("POST /widgets")));
    expect(Object.isFrozen(values("GET /items"))).toBe(true);
  });
});
