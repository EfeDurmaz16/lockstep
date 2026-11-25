import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundleExternalRefs, bundleWithTrace } from "../src/source/bundle.js";
import { parseOpenApi } from "./helpers/compat.js";

/** A spec folder on disk: `entry.yaml` plus the given files. */
function specDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-bundle-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

function entryWithSchemaRef(ref: string, extra = ""): string {
  return [
    "openapi: 3.0.3",
    "info: {title: Bundle, version: '1'}",
    "paths:",
    "  /x:",
    "    get:",
    "      operationId: getX",
    "      responses:",
    "        '200':",
    "          description: ok",
    "          content:",
    "            application/json:",
    "              schema:",
    `                $ref: '${ref}'`,
    extra,
  ].join("\n");
}

/** `aN` references `aN+1` twice: a DAG that a copy-per-use bundler turns into 2^N nodes. */
function doublingChain(levels: number): string {
  let out = "";
  for (let i = 0; i < levels; i++) {
    out += `a${i}:\n  type: object\n  properties:\n    x: {$ref: '#/a${i + 1}'}\n    y: {$ref: '#/a${i + 1}'}\n`;
  }
  return `${out}a${levels}: {type: string}\n`;
}

function parseEntry(dir: string) {
  const entry = join(dir, "entry.yaml");
  return parseOpenApi(entry, readFileSync(entry, "utf8"));
}

describe("bundleExternalRefs", () => {
  it("bundles a 22-level shared schema file in linear time and size", () => {
    // Before: 147 s and a 524 MB IR, because each `#/aN` use deep-copied its target.
    const dir = specDir({ "entry.yaml": entryWithSchemaRef("./ext.yaml#/a0"), "ext.yaml": doublingChain(22) });
    const started = Date.now();
    const ir = parseEntry(dir);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(JSON.stringify(ir).length).toBeLessThan(200_000);
    expect(Object.keys(ir.schemas).sort()).toEqual(Array.from({ length: 23 }, (_, i) => `a${i}`).sort());
  }, 20_000);

  it("hoists a shared target once and keeps its name at every use", () => {
    const dir = specDir({ "entry.yaml": entryWithSchemaRef("./ext.yaml#/a0"), "ext.yaml": doublingChain(2) });
    const bundled = bundleExternalRefs(
      { openapi: "3.0.3", paths: { "/x": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "./ext.yaml#/a0" } } } } } } } } },
      join(dir, "entry.yaml"),
    );
    const schemas = (bundled.components as { schemas: Record<string, { properties?: Record<string, unknown> }> }).schemas;
    expect(Object.keys(schemas)).toEqual(["a0", "a1", "a2"]);
    expect(schemas.a0?.properties).toEqual({ x: { $ref: "#/components/schemas/a1" }, y: { $ref: "#/components/schemas/a1" } });
    const ir = parseEntry(dir);
    const success = ir.resources[0]?.operations[0]?.success;
    expect(success?.kind === "object" && success.name).toBe("a0");
  });

  it("terminates on a cycle between two files and names both ends", () => {
    const dir = specDir({
      "entry.yaml": entryWithSchemaRef("./node.yaml"),
      "node.yaml": "type: object\nproperties:\n  edge: {$ref: './edge.yaml'}\n",
      "edge.yaml": "type: object\nproperties:\n  to: {$ref: './node.yaml'}\n",
    });
    const ir = parseEntry(dir);
    expect(Object.keys(ir.schemas).sort()).toEqual(["edge", "node"]);
    const to = ir.schemas.edge?.kind === "object" ? ir.schemas.edge.properties.to : undefined;
    expect(to && "name" in to ? to.name : undefined).toBe("node");
  });

  it("gives a component that is only an external ref its own name, not a second one", () => {
    const dir = specDir({
      "entry.yaml": entryWithSchemaRef("./pet.yaml", "components:\n  schemas:\n    Pet:\n      $ref: './pet.yaml'\n"),
      "pet.yaml": "type: object\nrequired: [id]\nproperties:\n  id: {type: string}\n",
    });
    const ir = parseEntry(dir);
    expect(Object.keys(ir.schemas)).toEqual(["Pet"]);
    const success = ir.resources[0]?.operations[0]?.success;
    expect(success?.kind === "object" && success.name).toBe("Pet");
  });

  it("does not reuse an entry schema name that differs only in case", () => {
    const dir = specDir({
      "entry.yaml": entryWithSchemaRef(
        "./widget.yaml",
        "components:\n  schemas:\n    Widget:\n      type: object\n      properties:\n        legacy: {type: boolean}\n",
      ),
      "widget.yaml": "type: object\nproperties:\n  id: {type: string}\n",
    });
    const ir = parseEntry(dir);
    expect(Object.keys(ir.schemas).sort()).toEqual(["Widget", "widget_2"]);
    expect(ir.schemas.Widget?.kind === "object" && Object.keys(ir.schemas.Widget.properties)).toEqual(["legacy"]);
  });

  it("hoists into definitions for Swagger 2", () => {
    const dir = specDir({
      "entry.yaml": [
        "swagger: '2.0'",
        "info: {title: S, version: '1'}",
        "paths:",
        "  /x:",
        "    get:",
        "      operationId: getX",
        "      responses:",
        "        '200':",
        "          description: ok",
        "          schema: {$ref: './defs.yaml#/Thing'}",
      ].join("\n"),
      "defs.yaml": "Thing:\n  type: object\n  properties:\n    part: {$ref: '#/Part'}\nPart:\n  type: object\n  properties:\n    n: {type: integer}\n",
    });
    const ir = parseEntry(dir);
    expect(Object.keys(ir.schemas).sort()).toEqual(["Part", "Thing"]);
  });

  it("names a `#/` ref inside an inlined file that points at nothing, instead of reading it against the entry", () => {
    const dir = specDir({
      "entry.yaml": entryWithSchemaRef("./ext.yaml#/Thing", "components:\n  schemas:\n    Missing: {type: string}\n"),
      "ext.yaml": "Thing:\n  type: object\n  properties:\n    gone: {$ref: '#/components/schemas/Missing'}\n",
    });
    const ir = parseEntry(dir);
    const rows = (ir.degraded ?? []).filter((row) => row.construct === "ref.file");
    expect(rows.map((row) => row.reason).join("\n")).toContain("./ext.yaml#/components/schemas/Missing");
    expect(ir.schemas.Thing?.kind === "object" && ir.schemas.Thing.properties.gone?.kind).not.toBe("string");
  });

  it("leaves a ref as a file row once the node budget is spent, instead of running out of memory", () => {
    const dir = specDir({ "entry.yaml": entryWithSchemaRef("./ext.yaml#/a0"), "ext.yaml": doublingChain(6) });
    const doc = { openapi: "3.0.3", paths: { "/x": { get: { responses: { 200: { content: { "application/json": { schema: { $ref: "./ext.yaml#/a0" } } } } } } } } };
    const bundled = bundleExternalRefs(doc, join(dir, "entry.yaml"), { nodeBudget: 20 });
    const text = JSON.stringify(bundled);
    expect(text).toContain('"$ref":"./ext.yaml#/a');
    expect(text).toContain('"$ref":"#/components/schemas/a0"');
  });

  it("inlines a shared path item per use, so an overlay can rename one without the other", () => {
    const dir = specDir({
      "entry.yaml": [
        "openapi: 3.0.3",
        "info: {title: P, version: '1'}",
        "paths:",
        "  /a: {$ref: './item.yaml'}",
        "  /b: {$ref: './item.yaml'}",
      ].join("\n"),
      "item.yaml": "get:\n  responses:\n    '200':\n      description: ok\n      content:\n        application/json:\n          schema: {$ref: './thing.yaml'}\n",
      "thing.yaml": "type: object\nproperties:\n  id: {type: string}\n",
    });
    const bundled = bundleExternalRefs(
      { openapi: "3.0.3", paths: { "/a": { $ref: "./item.yaml" }, "/b": { $ref: "./item.yaml" } } },
      join(dir, "entry.yaml"),
    );
    const paths = bundled.paths as Record<string, unknown>;
    expect(paths["/a"]).toEqual(paths["/b"]);
    expect(paths["/a"]).not.toBe(paths["/b"]);
    expect(Object.keys((bundled.components as { schemas: object }).schemas)).toEqual(["thing"]);
  });
});

describe("a tree with nothing to bundle", () => {
  const entry = (dir: string): string => join(dir, "entry.json");
  const selfContained = (): Record<string, unknown> => JSON.parse(JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Tree", version: "1" },
    paths: { "/x": { get: { responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/X" } } } } } } } },
    components: { schemas: { X: { type: "object", properties: { id: { type: "string" }, next: { $ref: "#/components/schemas/X" } } } } },
  })) as Record<string, unknown>;

  it("is handed back as it is, where the walk returns an equal copy", () => {
    // The walk rebuilt every object and array of a spec that names no other file: on PagerDuty (2.8 MB) that
    // copy took about as long as JSON.parse and left as much garbage.
    const dir = specDir({});
    const doc = selfContained();
    const walked = bundleWithTrace(doc, entry(dir));
    expect(walked.document).not.toBe(doc);
    const kept = bundleWithTrace(doc, entry(dir), { tree: true });
    expect(kept.document).toBe(doc);
    expect(kept).toEqual(walked);
    expect(kept.files).toEqual([]);
    expect(kept.origins.size).toBe(0);
  });

  it("is still walked when a ref leaves the document, a prefix map rewrites refs, or a key is __proto__", () => {
    const dir = specDir({ "widget.yaml": "type: object\nproperties: {id: {type: string}}\n" });
    const external = selfContained();
    (external.components as { schemas: Record<string, unknown> }).schemas.W = { $ref: "./widget.yaml" };
    const bundled = bundleWithTrace(external, entry(dir), { tree: true });
    expect(bundled.document).not.toBe(external);
    expect(bundled.files.map((file) => file.abs)).toEqual([join(dir, "widget.yaml")]);
    expect(bundled).toEqual(bundleWithTrace(external, entry(dir)));

    const rewritten = selfContained();
    expect(bundleWithTrace(rewritten, entry(dir), { tree: true, refs: { "#/components/schemas/": "./widget.yaml#/" } }).document).not.toBe(rewritten);

    // JSON.parse keeps "__proto__" as a key; the walk's copy does not, so such a document keeps the walk.
    const proto = JSON.parse('{"openapi":"3.0.3","paths":{},"x-meta":{"__proto__":{"a":1}}}') as Record<string, unknown>;
    const viaWalk = bundleWithTrace(proto, entry(dir));
    const viaTree = bundleWithTrace(proto, entry(dir), { tree: true });
    expect(viaTree.document).not.toBe(proto);
    expect(Object.keys(viaTree.document["x-meta"] as object)).toEqual(Object.keys(viaWalk.document["x-meta"] as object));
  });
});
