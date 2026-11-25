import { cpSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cursorAt } from "../src/source/cursor.js";
import { contentDigest, sniffDialect } from "../src/source/document.js";
import { loadApi } from "../src/source/load.js";

const MULTIFILE = resolve("test/fixtures/multifile");

function copyOfMultifile(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-load-"));
  cpSync(MULTIFILE, dir, { recursive: true });
  return dir;
}

describe("loadApi", () => {
  it("bundles the multi-file fixture and counts every file it read", () => {
    const doc = loadApi(join(MULTIFILE, "openapi.yaml"));
    expect(doc.dialect).toBe("openapi3.0");
    expect(doc.files.map((file) => [file.role, file.uri])).toEqual([
      ["entry", "openapi.yaml"],
      ["sibling", "parameters/id.yaml"],
      ["sibling", "schemas/widget.yaml"],
    ]);
    const sizes = ["openapi.yaml", "parameters/id.yaml", "schemas/widget.yaml"].map((name) => statSync(join(MULTIFILE, name)).size);
    expect(doc.files.map((file) => file.bytes)).toEqual(sizes);
    expect(doc.inputBytes).toBe(sizes.reduce((sum, size) => sum + size, 0));
    expect(doc.files[1]!.digest).toBe(contentDigest(readFileSync(join(MULTIFILE, "parameters/id.yaml"))));
    expect(doc.text).toBe(readFileSync(join(MULTIFILE, "openapi.yaml"), "utf8"));
    // The schema file is hoisted under its name; the parameter file is inlined where it was used.
    expect(doc.get("#/components/schemas/widget/title")).toBe("Widget");
    expect(doc.get("#/paths/~1widgets~1{id}/get/parameters/0/name")).toBe("id");
  });

  it("traces a pointer in the bundled document back to its file", () => {
    const doc = loadApi(join(MULTIFILE, "openapi.yaml"));
    expect(doc.origin("#/components/schemas/widget/properties/id")).toEqual({ uri: "schemas/widget.yaml", pointer: "#/properties/id" });
    expect(doc.origin("#/paths/~1widgets~1{id}/get/parameters/0/schema/type")).toEqual({ uri: "parameters/id.yaml", pointer: "#/schema/type" });
    expect(doc.origin("#/info/title")).toEqual({ uri: "openapi.yaml", pointer: "#/info/title" });
    expect(doc.origin("#/nowhere")).toBeUndefined();
  });

  it("digests what the document is, not where it sits", () => {
    const first = copyOfMultifile();
    const second = copyOfMultifile();
    writeFileSync(join(second, "renamed.yaml"), readFileSync(join(second, "openapi.yaml")));
    const a = loadApi(join(first, "openapi.yaml"));
    expect(loadApi(join(second, "renamed.yaml")).digest).toBe(a.digest);
    expect(a.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    writeFileSync(join(second, "schemas/widget.yaml"), readFileSync(join(second, "schemas/widget.yaml"), "utf8").replace("Widget", "Gadget"));
    expect(loadApi(join(second, "openapi.yaml")).digest).not.toBe(a.digest);
  });

  it("applies an overlay before and after bundling, and counts it", () => {
    const doc = loadApi(join(MULTIFILE, "openapi.yaml"), {
      overlay: {
        servers: ["https://api.example.test/v1"],
        auth: { kind: "bearer" },
        operationIds: { "GET /widgets/{id}": "fetchWidget" },
      },
    });
    expect(doc.get("#/servers")).toEqual([{ url: "https://api.example.test/v1" }]);
    expect(doc.get("#/components/securitySchemes/OverlayAuth")).toEqual({ type: "http", scheme: "bearer" });
    expect(doc.get("#/paths/~1widgets~1{id}/get/operationId")).toBe("fetchWidget");
    const overlay = doc.files.find((file) => file.role === "overlay");
    expect(overlay?.uri).toBe("overlay");
    expect(doc.inputBytes).toBe(doc.files.reduce((sum, file) => sum + file.bytes, 0));
  });

  it("bundles from a map of prefetched remote documents, following redirects, and never fetches", () => {
    const text = [
      "openapi: 3.1.0",
      "info: {title: Remote, version: '1'}",
      "paths:",
      "  /r:",
      "    get:",
      "      responses:",
      "        '200':",
      "          description: ok",
      "          content:",
      "            application/json:",
      "              schema: {$ref: 'https://specs.example.test/v1/schemas.yaml#/Thing'}",
    ].join("\n");
    const served = { Thing: { type: "object", properties: { id: { type: "string" } } } };
    const doc = loadApi("remote.yaml", {
      text,
      remoteDocs: { "https://cdn.example.test/schemas.yaml": served },
      remoteRedirects: { "https://specs.example.test/v1/schemas.yaml": "https://cdn.example.test/schemas.yaml" },
    });
    expect(doc.dialect).toBe("openapi3.1");
    expect(doc.get("#/components/schemas/Thing/properties/id/type")).toBe("string");
    expect(doc.origin("#/components/schemas/Thing/properties")).toEqual({ uri: "https://cdn.example.test/schemas.yaml", pointer: "#/Thing/properties" });
    const remote = doc.files.find((file) => file.role === "remote");
    expect(remote).toMatchObject({ uri: "https://cdn.example.test/schemas.yaml", bytes: Buffer.byteLength(JSON.stringify(served)) });
    expect(doc.inputBytes).toBe(Buffer.byteLength(text) + remote!.bytes);
    // Not prefetched: the ref stays a URL ref, nothing is read, and nothing throws.
    const offline = loadApi("remote.yaml", { text, remoteDocs: {} });
    expect(offline.files.map((file) => file.role)).toEqual(["entry"]);
  });

  it("refuses a document that is not OpenAPI with the parser's messages", () => {
    expect(() => loadApi("notes.yaml", { text: "title: Notes\nitems: [1, 2]\n" })).toThrow(
      "notes.yaml is not an OpenAPI document: no openapi or swagger version and no paths.",
    );
    expect(() => loadApi("malformed-paths.yaml", { text: "openapi: 3.1.0\ninfo: {title: M, version: '1'}\npaths:\n  - /widgets\n" })).toThrow(
      "malformed-paths.yaml is not an OpenAPI document: paths must be an object.",
    );
    // A document that is not an object at all (a list, or empty) is refused the same way, not with a TypeError.
    expect(() => loadApi("list.yaml", { text: "- openapi\n- paths\n" })).toThrow(
      "list.yaml is not an OpenAPI document: no openapi or swagger version and no paths.",
    );
    expect(() => loadApi("empty.yaml", { text: "" })).toThrow("empty.yaml is not an OpenAPI document: no openapi or swagger version and no paths.");
  });

  it("accepts a webhooks-only document and names dialects", () => {
    const doc = loadApi("hooks.yaml", { text: "openapi: 3.1.0\ninfo: {title: H, version: '1'}\nwebhooks: {}\n" });
    expect(doc.dialect).toBe("openapi3.1");
    expect(loadApi("s.json", { text: JSON.stringify({ swagger: "2.0", info: { title: "S", version: "1" }, paths: {} }) }).dialect).toBe("swagger2");
    expect(sniffDialect("api.yaml", "openapi: 3.2.0\n")).toBe("openapi3.2");
    expect(sniffDialect("api.json", '{"openapi": "3.0.3"}')).toBe("openapi3.0");
    expect(sniffDialect("schema.graphql", "type Query { a: Int }")).toBe("graphql");
  });

  it("reads a percent-escaped $ref fragment as RFC 6901 section 6 says, and leaves a key that holds a % alone", () => {
    const text = JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Escapes", version: "1" },
      paths: {
        "/checks/{check_id}/alerts": {
          get: { responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } } },
        },
        "/checks/{check_id}/alerts/{alert_id}": {
          put: {
            requestBody: { content: { "application/json": { schema: { $ref: "#/paths/~1checks~1%7Bcheck_id%7D~1alerts/get/responses/200/content/application~1json/schema" } } } },
            responses: { "204": { description: "done" } },
          },
        },
      },
      components: { schemas: { "Rate%25": { type: "number" }, Use: { $ref: "#/components/schemas/Rate%25" }, Broken: { $ref: "#/components/schemas/Gone%2" } } },
    });
    const doc = loadApi("escapes.json", { text });
    const paths = doc.root.paths as Record<string, { put: { requestBody: { content: Record<string, { schema: { $ref: string } }> } } }>;
    const body = paths["/checks/{check_id}/alerts/{alert_id}"]!.put.requestBody.content["application/json"]!.schema;
    expect(body.$ref).toBe("#/paths/~1checks~1{check_id}~1alerts/get/responses/200/content/application~1json/schema");
    expect(doc.get(body.$ref)).toMatchObject({ type: "object" });
    // A key spelled with a % resolves as written and is not decoded; a bad escape is left as it is.
    const schemas = (doc.root.components as { schemas: Record<string, { $ref?: string }> }).schemas;
    expect(schemas.Use!.$ref).toBe("#/components/schemas/Rate%25");
    expect(schemas.Broken!.$ref).toBe("#/components/schemas/Gone%2");
  });

  it("hands GraphQL SDL back as text", () => {
    const sdl = "type Query {\n  widget(id: ID!): Widget\n}\n\ntype Widget {\n  id: ID!\n}\n";
    const doc = loadApi("schema.graphql", { text: sdl });
    expect(doc.dialect).toBe("graphql");
    expect(doc.sdl).toBe(sdl);
    expect(doc.root).toEqual({});
    expect(doc.inputBytes).toBe(Buffer.byteLength(sdl));
  });
});

describe("NodeCursor", () => {
  it("takes keywords, reports the rest once, and opens children without following refs", () => {
    const doc = loadApi(join(MULTIFILE, "openapi.yaml"));
    const op = cursorAt(doc, "#/paths/~1widgets~1{id}/get", "operation");
    expect(op.pointer).toBe("#/paths/~1widgets~1{id}/get");
    expect(op.has("operationId")).toBe(true);
    expect(op.take<string>("operationId")).toBe("getWidget");
    expect(op.take("missing")).toBeUndefined();
    const param = op.child("parameters", "parameter", 0);
    expect(param?.pointer).toBe("#/paths/~1widgets~1{id}/get/parameters/0");
    expect(param?.take("in")).toBe("path");
    expect(param?.rest()).toEqual(["name", "required", "schema"]);
    const ok = op.child("responses", "response", "200");
    expect(ok?.context).toBe("response");
    const schema = ok?.child("content", "mediaType", "application/json")?.child("schema", "schema");
    // The bundled schema is a local ref; the cursor sees the ref, not its target.
    expect(schema?.rest()).toEqual(["$ref"]);
    expect(op.rest()).toEqual([]);
    expect(op.child("operationId", "schema")).toBeUndefined();
    expect(cursorAt(doc, "#/nowhere", "schema").rest()).toEqual([]);
  });
});

describe("a JSON spec is parsed once", () => {
  const SPEC = JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Once", version: "1" },
    paths: { "/x": { get: { operationId: "getX", responses: { "200": { description: "ok" } } } } },
  });

  it("the command path hands the sniff's JSON value to the loader", async () => {
    // The format sniff parses JSON text whole to name it, and the loader then parsed the same text again:
    // 9 ms and 20 MB of garbage on a 2.8 MB spec, in every command.
    const { parseApiSource } = await import("../src/commands/spec-load.js");
    const { vi } = await import("vitest");
    const parse = vi.spyOn(JSON, "parse");
    try {
      const api = parseApiSource("once.json", SPEC);
      expect(parse.mock.calls.filter(([text]) => text === SPEC).length).toBe(1);
      expect(api.resources.flatMap((resource) => resource.operations).map((op) => op.path)).toEqual(["/x"]);
    } finally {
      parse.mockRestore();
    }
  });

  it("the loader reads `parsed` in place of the text, and a self-contained JSON tree is not copied", () => {
    const parsed = JSON.parse(SPEC) as Record<string, unknown>;
    const dir = mkdtempSync(join(tmpdir(), "lockstep-load-"));
    const file = join(dir, "once.json");
    writeFileSync(file, SPEC);
    const doc = loadApi(file, { text: SPEC, parsed });
    expect(doc.root).toBe(parsed);
    expect(loadApi(file, { text: SPEC }).root).toEqual(parsed);
  });

  it("the sniff keeps the value only where parseSpecText would read the same text with JSON.parse", async () => {
    const { sniffSpec } = await import("../src/spec-format.js");
    expect(sniffSpec(SPEC).json).toEqual(JSON.parse(SPEC));
    expect("json" in sniffSpec(`\uFEFF${SPEC}`)).toBe(false);
    expect("json" in sniffSpec("[1, 2]")).toBe(false);
    expect("json" in sniffSpec("openapi: 3.0.3\npaths: {}\n")).toBe(false);
    expect(sniffSpec(SPEC).sniff.format).toBe("openapi");
  });
});
