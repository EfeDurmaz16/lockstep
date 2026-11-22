// A schema change is attributed to the operations whose request or response reaches the schema, read from the
// graph's reverse edges (design-pr3 G4.10), not from a text search of each operation's success and body.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { indexGraph } from "../src/graph/index.js";
import { legacyApi, legacyOrigin } from "../src/graph/legacy.js";
import { parseGraphql } from "../src/graphql.js";
import { diffIr, type Change, type ImpactReport } from "../src/impact.js";
import type { ApiIR } from "../src/ir.js";
import { parseSpecText } from "../src/source/document.js";
import { isRecord } from "../src/source/json.js";
import { stringifyYaml } from "../src/source/yaml.js";

const scratch = mkdtempSync(join(tmpdir(), "lockstep-impact-graph-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const ok = (schema: unknown) => ({ description: "ok", content: { "application/json": { schema } } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

function shop(order: Record<string, unknown>): Record<string, unknown> {
  return {
    openapi: "3.0.3",
    info: { title: "Shop", version: "1" },
    paths: {
      "/orders": {
        get: { operationId: "listOrders", responses: { "200": ok({ type: "array", items: ref("Order") }) } },
        post: { operationId: "createOrder", requestBody: { content: { "application/json": { schema: ref("Order") } } }, responses: { "201": { description: "created" } } },
      },
      "/invoices/{id}": {
        get: {
          operationId: "getInvoice",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": ok(ref("Invoice")) },
        },
      },
      // The name is a prefix of another schema's name, and a description says it: neither operation uses the schema.
      "/items": { get: { operationId: "listItems", responses: { "200": ok(ref("OrderItem")) } } },
      "/notes": { get: { operationId: "listNotes", responses: { "200": ok({ type: "object", description: "Order notes", properties: { text: { type: "string" } } }) } } },
      // Only an error body holds it.
      "/refunds": {
        post: {
          operationId: "createRefund",
          requestBody: { content: { "application/json": { schema: { type: "object", properties: { amount: { type: "integer" } } } } } },
          responses: { "201": { description: "refunded" }, "409": { description: "conflict", content: { "application/json": { schema: ref("Order") } } } },
        },
      },
    },
    components: {
      schemas: {
        Order: order,
        Invoice: { type: "object", properties: { order: ref("Order") } },
        OrderItem: { type: "object", properties: { sku: { type: "string" } } },
      },
    },
  };
}

function load(name: string, doc: Record<string, unknown>): ApiIR {
  const path = join(scratch, name);
  writeFileSync(path, stringifyYaml(doc));
  return legacyApi(path);
}

/** The operations a change names, by method and path (the docs surface). */
function attributed(change: Change | undefined): string[] {
  return (change?.surfaces ?? []).filter((hit) => hit.surface === "docs").map((hit) => hit.name).sort();
}

function changeAt(report: ImpactReport, path: string, category: Change["category"]): Change | undefined {
  return report.changes.find((change) => change.path === path && change.category === category);
}

/** The same IR with no graph behind it: the legacy origin is a non-enumerable symbol, so a spread drops it. */
function withoutGraph(api: ApiIR): ApiIR {
  return { ...api };
}

describe("schema change attribution", () => {
  const before = load("before.yaml", shop({ type: "object", required: ["id"], properties: { id: { type: "string" }, total: { type: "integer" } } }));
  const after = load("after.yaml", shop({ type: "object", required: ["id", "currency"], properties: { id: { type: "string" }, total: { type: "integer" }, currency: { type: "string" } } }));

  it("names the operations whose request or response reaches the schema, through nesting, bodies and error bodies", () => {
    expect(legacyOrigin(after)).toBeDefined();
    const change = changeAt(diffIr(before, after), "schema.Order.currency", "required-added");
    expect(change?.kind).toBe("breaking");
    expect(attributed(change)).toEqual(["GET /invoices/{id}", "GET /orders", "POST /orders", "POST /refunds"]);
    // The same set the index gives.
    const index = indexGraph(legacyOrigin(after)!.graph);
    expect(index.operationsUsing("c:Order" as never).map(String).sort()).toEqual(["GET /invoices/{id}", "GET /orders", "POST /orders", "POST /refunds"]);
  });

  it("keeps the text search for an IR with no graph behind it, which matched a name inside another name and missed error bodies", () => {
    const change = changeAt(diffIr(withoutGraph(before), withoutGraph(after)), "schema.Order.currency", "required-added");
    expect(attributed(change)).toEqual(["GET /invoices/{id}", "GET /items", "GET /orders", "POST /orders"]);
  });

  it("still diffs a GraphQL IR from parseGraphql, which has no graph, by the text search", () => {
    const path = "examples/linear/schema.graphql";
    const text = readFileSync(path, "utf8");
    const name = /^type (\w+) \{/m.exec(text)![1]!;
    const changed = text.replace(new RegExp(`^type ${name} \\{`, "m"), `type ${name} {\n  lockstepProbe: String`);
    const left = parseGraphql(path, text);
    const right = parseGraphql(path, changed);
    expect(legacyOrigin(right)).toBeUndefined();
    expect(() => diffIr(left, right)).not.toThrow();
  });
});

// Opt-in: the attribution count on the pinned Intercom spec, when LOCKSTEP_CORPUS_SPECS lists s53-intercom.
const LIST = process.env.LOCKSTEP_CORPUS_SPECS;
const INTERCOM = LIST ? (JSON.parse(readFileSync(LIST, "utf8")) as Record<string, string>)["s53-intercom"] : undefined;

describe.runIf(Boolean(INTERCOM))("attribution on the pinned Intercom spec", () => {
  it("counts operations per changed component, graph against text search", () => {
    const text = readFileSync(INTERCOM!, "utf8");
    const doc = parseSpecText(text) as Record<string, unknown>;
    const schemas = (doc.components as { schemas: Record<string, unknown> }).schemas;
    // Every object component gains an optional property of its own name, so each reports one field-added change
    // (diffIr merges the changes a property makes wherever its schema is inlined, surfaces included).
    const probed = structuredClone(doc) as typeof doc;
    const names: string[] = [];
    const probe = (name: string): string => `lockstep_probe_${names.indexOf(name)}`;
    for (const [name, schema] of Object.entries((probed.components as { schemas: Record<string, unknown> }).schemas)) {
      if (!isRecord(schema) || !isRecord(schema.properties)) continue;
      names.push(name);
      schema.properties[probe(name)] = { type: "string" };
    }
    const before = load("intercom-before.json", doc);
    const after = load("intercom-after.json", probed);
    const count = (report: ImpactReport) => {
      let total = 0;
      let named = 0;
      const per = new Map<string, string[]>();
      for (const name of names) {
        const ops = attributed(report.changes.find((change) => change.category === "field-added" && change.after === probe(name)));
        per.set(name, ops);
        total += ops.length;
        if (ops.length) named += 1;
      }
      return { total, named, per };
    };
    const graph = count(diffIr(before, after));
    const textSearch = count(diffIr(withoutGraph(before), withoutGraph(after)));
    const differs = names.filter((name) => graph.per.get(name)!.join() !== textSearch.per.get(name)!.join());
    const only = (a: Map<string, string[]>, b: Map<string, string[]>) =>
      names.reduce((sum, name) => sum + a.get(name)!.filter((op) => !b.get(name)!.includes(op)).length, 0);
    console.log(JSON.stringify({
      components: Object.keys(schemas).length,
      probed: names.length,
      operations: before.resources.reduce((sum, resource) => sum + resource.operations.length, 0),
      graph: { attributions: graph.total, componentsWithAnOperation: graph.named },
      textSearch: { attributions: textSearch.total, componentsWithAnOperation: textSearch.named },
      componentsThatDiffer: differs.length,
      onlyGraph: only(graph.per, textSearch.per),
      onlyTextSearch: only(textSearch.per, graph.per),
      examples: differs.slice(0, 5).map((name) => ({ name, graph: graph.per.get(name)!.length, textSearch: textSearch.per.get(name)!.length })),
    }));
    expect(graph.total).toBeGreaterThan(0);
  }, 600_000);
});
