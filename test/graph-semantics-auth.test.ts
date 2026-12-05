import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HTTP_METHODS, type AuthRequirement, type AuthScheme } from "../src/ir.js";
import { pathForNaming } from "../src/shape.js";
import { cursorAt } from "../src/source/cursor.js";
import type { SourceDocument } from "../src/source/document.js";
import { isRecord } from "../src/source/json.js";
import { loadApi } from "../src/source/load.js";
import { pointerOf } from "../src/source/pointers.js";
import type { Diagnostic } from "../src/graph/diagnostics.js";
import { INFERRED_HEADER_SCHEME, lowerAuth, operationAuth, operationsDeclareSecurity } from "../src/graph/semantics/auth.js";
import type { AuthModel, AuthRequirementUse, AuthSchemeDecl, OperationAuth } from "../src/graph/types.js";
import { parseV1 } from "./support/parse-v1/index.js";

function load(spec: unknown): SourceDocument {
  return loadApi("spec.json", { text: JSON.stringify(spec) });
}

/** Every operation of the document in v1's order: paths as written, then HTTP_METHODS. */
function operations(doc: SourceDocument, model: AuthModel, diagnostics: Diagnostic[]): { method: string; path: string; auth: OperationAuth }[] {
  const declares = operationsDeclareSecurity(doc);
  const out: { method: string; path: string; auth: OperationAuth }[] = [];
  const paths = isRecord(doc.root.paths) ? doc.root.paths : {};
  for (const [path, item] of Object.entries(paths)) {
    if (!isRecord(item)) continue;
    for (const method of HTTP_METHODS) {
      if (!isRecord(item[method])) continue;
      const cursor = cursorAt(doc, pointerOf("paths", path, method), "operation");
      out.push({ method, path, auth: operationAuth(model, cursor, declares, diagnostics) });
    }
  }
  return out;
}

const ops = (spec: unknown) => {
  const doc = load(spec);
  const diagnostics: Diagnostic[] = [];
  const model = lowerAuth(doc, diagnostics);
  return { model, diagnostics, operations: operations(doc, model, diagnostics) };
};

const ok = { responses: { "200": { description: "ok" } } };

describe("lowerAuth and operationAuth", () => {
  it("keeps an AND requirement as one alternative with every scheme", () => {
    const { model, operations: [op] } = ops({
      openapi: "3.0.3",
      info: { title: "t", version: "1" },
      components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "X-Key" }, sig: { type: "apiKey", in: "header", name: "X-Sig" } } },
      security: [{ sig: [], key: [] }],
      paths: { "/a": { get: ok } },
    });
    expect(model.defaultSource).toBe("declared");
    expect(model.default).toEqual([{ schemes: [{ scheme: "key", scopes: [] }, { scheme: "sig", scopes: [] }] }]);
    expect(op!.auth).toEqual({ requirements: model.default, inherited: true });
  });

  it("infers a header key when nothing is declared and a key header covers most operations", () => {
    const keyParam = { name: "xi-api-key", in: "header", required: true, schema: { type: "string" } };
    const { model, operations: list } = ops({
      openapi: "3.0.3",
      info: { title: "t", version: "1" },
      components: { parameters: { Key: keyParam } },
      paths: {
        "/a": { get: { ...ok, parameters: [{ $ref: "#/components/parameters/Key" }] } },
        "/b": { post: { ...ok, parameters: [keyParam] } },
        "/c": { get: ok },
      },
    });
    expect(model.schemes.get(INFERRED_HEADER_SCHEME)).toEqual({ kind: "inferredHeaderKey", name: "xi-api-key", pointer: "#/components/parameters/Key" });
    expect(model.defaultSource).toBe("inferred");
    expect(model.default).toEqual([{ schemes: [{ scheme: INFERRED_HEADER_SCHEME, scopes: [] }] }]);
    expect(list.every((op) => op.auth.inherited && op.auth.requirements === model.default)).toBe(true);
  });

  it("names a scheme the kit cannot send unsupported and degrades the operation that needs it to the default", () => {
    const { model, operations: [op], diagnostics } = ops({
      openapi: "3.0.3",
      info: { title: "t", version: "1" },
      components: { securitySchemes: { digest: { type: "http", scheme: "Digest" }, token: { type: "http", scheme: "bearer", bearerFormat: "JWT" } } },
      security: [{ token: [] }],
      paths: { "/a": { get: { ...ok, security: [{ digest: [] }] } }, "/b": { get: { ...ok, security: [{ token: [], ghost: [], digest: [] }, { token: "write" }] } } },
    });
    expect(model.schemes.get("digest")).toEqual({ kind: "unsupported", raw: "digest", pointer: "#/components/securitySchemes/digest" });
    expect(model.schemes.get("token")).toEqual({ kind: "bearer", format: "JWT", pointer: "#/components/securitySchemes/token" });
    expect(op!.auth).toEqual({ requirements: [{ schemes: [{ scheme: "token", scopes: [] }] }], inherited: true, degraded: "scheme digest is not supported (digest)" });
    expect(diagnostics).toEqual([{
      code: "auth.unusable",
      severity: "degraded",
      message: "scheme digest is not supported (digest); the operation falls back to the API default (token) and may be refused by the server",
      pointer: "#/paths/~1a/get/security",
      path: "/a",
      method: "get",
    }, {
      code: "auth.unusable",
      severity: "degraded",
      message: "scheme digest is not supported (digest) and scheme ghost is not declared; that alternative is not offered, the operation authenticates with token",
      pointer: "#/paths/~1b/get/security",
      path: "/b",
      method: "get",
    }, {
      code: "auth.scopes",
      severity: "degraded",
      message: "token scopes are not an array of strings; read as [write]",
      pointer: "#/paths/~1b/get/security",
      path: "/b",
      method: "get",
    }]);
  });

  it("lets an operation override the root, and an explicit [] make it public", () => {
    const { operations: [scoped, open, inherited] } = ops({
      openapi: "3.0.3",
      info: { title: "t", version: "1" },
      components: { securitySchemes: { oauth: { type: "oauth2", flows: { clientCredentials: { tokenUrl: "/token", scopes: { read: "r" } } } }, key: { type: "apiKey", in: "query", name: "k" } } },
      security: [{ key: [] }],
      paths: { "/a": { get: { ...ok, security: [{ oauth: ["read", "read"] }] } }, "/b": { get: { ...ok, security: [] } }, "/c": { get: ok } },
    });
    expect(scoped!.auth).toEqual({ requirements: [{ schemes: [{ scheme: "oauth", scopes: ["read"] }] }], inherited: false });
    expect(open!.auth).toEqual({ requirements: [], inherited: false });
    expect(inherited!.auth).toEqual({ requirements: [{ schemes: [{ scheme: "key", scopes: [] }] }], inherited: true });
  });

  it("falls back to the first declared scheme without root security, and keeps an omitting operation public when a sibling declares its own", () => {
    const { model, operations: [own, omitting, unusable], diagnostics } = ops({
      openapi: "3.0.3",
      info: { title: "t", version: "1" },
      components: { securitySchemes: { b: { type: "http", scheme: "basic" }, a: { type: "mutualTLS" } } },
      paths: { "/own": { get: { ...ok, security: [{ b: [] }] } }, "/omit": { get: ok }, "/bad": { get: { ...ok, security: [{ ghost: [] }] } } },
    });
    expect(model.defaultSource).toBe("inferred");
    expect(model.default).toEqual([{ schemes: [{ scheme: "b", scopes: [] }] }]);
    expect(own!.auth.inherited).toBe(false);
    expect(omitting!.auth).toEqual({ requirements: [], inherited: false });
    expect(unusable!.auth).toEqual({ requirements: model.default, inherited: true, degraded: "scheme ghost is not declared" });
    expect(diagnostics.map((row) => row.message)).toEqual([
      "scheme ghost is not declared; the operation falls back to the first declared scheme (b) and may be refused by the server",
    ]);
  });
});

/* ------------------------------------------------------------------------
 * Parity with v1. The projection below is this test's oracle of v1's
 * compatibility fields; the legacy view owns the product copy.
 * --------------------------------------------------------------------- */

const V1_INFERRED = "__lockstep_inferred_header";

function v1Scheme(decl: AuthSchemeDecl): AuthScheme {
  switch (decl.kind) {
    case "bearer":
    case "oauth2":
    case "openIdConnect":
      return { kind: "bearer", in: "header", name: "Authorization", scheme: "bearer" };
    case "basic":
      return { kind: "basic", in: "header", name: "Authorization", scheme: "basic" };
    case "apiKey":
      return { kind: "apiKey", in: decl.in, name: decl.name };
    case "inferredHeaderKey":
      return { kind: "apiKey", in: "header", name: decl.name };
    case "unsupported":
      return { kind: "none", ...(decl.raw ? { scheme: decl.raw } : {}) };
  }
}

const v1Name = (id: string): string => (id === INFERRED_HEADER_SCHEME ? V1_INFERRED : id);
const v1Requirements = (list: readonly AuthRequirementUse[]): AuthRequirement[] =>
  list.map((alternative) => ({ schemes: alternative.schemes.map((entry) => ({ name: v1Name(entry.scheme), scopes: [...entry.scopes] })) }));

const PARITY = [
  "test/fixtures/auth-authority.openapi.json",
  "test/fixtures/cli-two-scheme-auth.yaml",
  "test/fixtures/openrouter-management-auth.yaml",
  "test/fixtures/polar-oauth-token.json",
];

/** Requirement alternatives as a sorted list of their JSON text: the same OR whatever its order. */
const asSet = (list: readonly unknown[] | undefined): string[] | undefined => list?.map((item) => JSON.stringify(item)).sort();

describe("auth parity with v1", () => {
  for (const file of PARITY) {
    it(`records the schemes and requirements parseV1 records on ${file}`, () => {
      const text = readFileSync(file, "utf8");
      const ir = parseV1(file, text);
      const doc = loadApi(file, { text });
      const diagnostics: Diagnostic[] = [];
      const model = lowerAuth(doc, diagnostics);
      const graphOps = operations(doc, model, diagnostics);

      const schemes = Object.fromEntries([...model.schemes].map(([id, decl]) => [v1Name(id), v1Scheme(decl)]));
      expect(Object.keys(schemes).length ? schemes : undefined).toEqual(ir.authSchemes);
      // v1 sorted the alternatives of an OR; the graph keeps the spec's order (the first satisfied one is sent),
      // so the two hold the same alternatives, compared as sets.
      expect(asSet(v1Requirements(model.default))).toEqual(asSet(ir.authRequirements));

      const v1Ops = ir.resources.flatMap((resource) => resource.operations);
      expect(v1Ops.length).toBeGreaterThan(0);
      let compared = 0;
      for (const op of v1Ops) {
        const matches = graphOps.filter((candidate) => candidate.method === op.method && (pathForNaming(candidate.path) || "/") === op.path);
        expect(matches, `${op.method} ${op.path}`).toHaveLength(1);
        const graph = matches[0]!.auth;
        expect(asSet(v1Requirements(graph.requirements)), `${op.method} ${op.path}`).toEqual(asSet(op.authRequirements));
        expect(graph.degraded !== undefined, `${op.method} ${op.path}`).toBe(op.authDegraded === true);
        compared += 1;
      }
      expect(compared).toBe(v1Ops.length);

      // v1 sorts its rows by severity and construct; compare as sorted lists.
      const order = (rows: { code?: string; message: string; pointer?: string }[]) =>
        rows.sort((a, b) => `${a.code} ${a.pointer} ${a.message}`.localeCompare(`${b.code} ${b.pointer} ${b.message}`));
      const v1Rows = order((ir.degraded ?? []).filter((row) => row.construct?.startsWith("auth."))
        .map((row) => ({ code: row.construct, message: row.reason, pointer: row.pointer, path: row.path, method: row.method })));
      const rows = order(diagnostics.map((row) => ({ code: row.code, message: row.message, pointer: row.pointer, path: row.path, method: row.method })));
      expect(rows).toEqual(v1Rows);
    });
  }
});
