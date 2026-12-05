// The legacy view's two modes and its side projections (design-pr3 3.6, 4.8, G4.3).
// By reference: every use of a component is a ref, api.schemas holds each component once, and the
// view says the same thing as the resolved view once both are in ref-normal form.
// legacyConstraints and legacyExampleHints: equal to the frozen v1 side readers on every fixture
// spec, read over the same loaded document; the only differences are listed below with a reason.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ApiIR, Schema } from "../src/ir.js";
import { legacyConstraints, legacyExampleHints, legacyOrigin, toLegacyIr } from "../src/graph/legacy.js";
import { lowerApi, openApi } from "../src/graph/lower.js";
import type { RouteConstraints, SpecConstraints } from "../src/graph/values.js";
import type { ExampleHints } from "../src/example-synth.js";
import type { ClientModel } from "../src/client/model.js";
import { loadApi } from "../src/source/load.js";
import { TRANSPORT_HEADER_NAMES } from "../src/source/keywords.js";
import { LEGACY_MODES, legacyViewMode } from "../src/legacy-emit/modes.js";
import { prettyJsonLength } from "../src/legacy-emit/plan.js";
import { comparable, deepDiff, fixtureSpecs, pathText } from "./support/graph-diff.js";
import { specConstraintsV1 } from "./support/parse-v1/index.js";
import { exampleHintsFromDoc } from "./support/parse-v1/example-hints.js";

const specs = fixtureSpecs();

function graphOf(file: string) {
  const doc = loadApi(file, { text: readFileSync(file, "utf8") });
  return { doc, graph: lowerApi(doc) };
}

/** Every schema node under an operation or webhook, with the path that reached it; refs are not followed. */
function* walkUses(api: ApiIR): Generator<{ at: string; node: Schema }> {
  const seen = new Set<Schema>();
  function* walk(node: Schema | undefined, at: string): Generator<{ at: string; node: Schema }> {
    if (!node || seen.has(node)) return;
    seen.add(node);
    yield { at, node };
    if (node.kind === "object") for (const [key, value] of Object.entries(node.properties)) yield* walk(value, `${at}.${key}`);
    if (node.kind === "array") yield* walk(node.items, `${at}[]`);
    if (node.kind === "union") for (const [index, variant] of node.variants.entries()) yield* walk(variant, `${at}|${index}`);
  }
  for (const resource of api.resources) {
    for (const op of resource.operations) {
      for (const param of [...op.pathParams, ...op.queryParams, ...op.headerParams, ...op.cookieParams]) yield* walk(param.schema, `${op.id}:${param.name}`);
      yield* walk(op.body, `${op.id}:body`);
      yield* walk(op.success, `${op.id}:success`);
      for (const [status, body] of Object.entries(op.errorBodies ?? {})) yield* walk(body, `${op.id}:${status}`);
      yield* walk(op.streamEvent, `${op.id}:event`);
    }
  }
  for (const event of api.webhooks?.events ?? []) yield* walk(event.body, `webhook:${event.name}`);
  for (const [name, schema] of Object.entries(api.schemas)) {
    // A component's own node is the definition; what sits under it is a use.
    if (schema.kind === "object") for (const [key, value] of Object.entries(schema.properties)) yield* walk(value, `${name}.${key}`);
    if (schema.kind === "array") yield* walk(schema.items, `${name}[]`);
    if (schema.kind === "union") for (const [index, variant] of schema.variants.entries()) yield* walk(variant, `${name}|${index}`);
  }
}

describe("toLegacyIr by reference", () => {
  it("finds the fixture specs", () => {
    expect(specs.length).toBeGreaterThan(80);
  });

  for (const { id, file } of specs) {
    it(`${id}: refs at every component use, one definition each, the same API as resolved`, () => {
      const { graph } = graphOf(file);
      const resolved = toLegacyIr(graph);
      const byReference = toLegacyIr(graph, { mode: "by-reference" });
      expect(Object.keys(byReference.schemas)).toEqual(Object.keys(resolved.schemas));
      const components = new Set(Object.keys(byReference.schemas));
      const expanded = [...walkUses(byReference)].filter(({ node }) => node.kind === "object" && node.name !== undefined && components.has(node.name));
      expect(expanded.map(({ at, node }) => `${at}: ${node.kind === "object" ? node.name : ""}`)).toEqual([]);
      // In ref-normal form the two modes are one API. One known difference: a recursive component that
      // is not an object (an array or union of itself) is cut where it first reaches itself; resolved mode
      // expands it once more, because it cuts only at the decl being built.
      const { inlined: _a, collapsed: _b, ...left } = comparable(resolved);
      const { inlined: _c, collapsed: _d, ...right } = comparable(byReference);
      const cycleCut = (a: unknown, b: unknown): boolean => {
        const ref = b as Schema | undefined;
        const target = ref?.kind === "ref" ? resolved.schemas[ref.name] : undefined;
        return Boolean(target && target.kind !== "object" && (a as Schema | undefined)?.kind === target.kind);
      };
      const differences = deepDiff(left, right).filter((entry) => !cycleCut(entry.a, entry.b));
      expect(differences.map((entry) => `${pathText(entry.path)}: ${JSON.stringify(entry.a)?.slice(0, 120)} -> ${JSON.stringify(entry.b)?.slice(0, 120)}`)).toEqual([]);
      expect(legacyOrigin(byReference)).toEqual({ graph, mode: "by-reference" });
      expect(legacyOrigin(resolved)?.mode).toBe("resolved");
    });
  }

  it("keeps a nullable use of a component as a nullable ref, and shares one ref node per component", () => {
    const { graph } = graphOf("test/fixtures/graph/addresses.yaml");
    const api = toLegacyIr(graph, { mode: "by-reference" });
    const order = api.schemas.Order;
    expect(order?.kind).toBe("object");
    if (order?.kind !== "object") return;
    expect(order.properties.billing).toEqual({ kind: "ref", name: "Address" });
    expect(order.properties.shipping).toBe(order.properties.billing);
    expect(Object.isFrozen(order.properties.billing)).toBe(true);
    const nullable = [...walkUses(api)].find(({ node }) => node.kind === "ref" && node.name === "Address" && node.nullable);
    expect(nullable?.node).toEqual({ kind: "ref", name: "Address", nullable: true });
  });

  it("is what openApi's graph gives too", () => {
    const { graph, index, doc } = openApi("examples/harbor/openapi.yaml");
    expect(index.graph).toBe(graph);
    expect(doc.dialect).toBe("openapi3.0");
    expect(toLegacyIr(graph, { mode: "by-reference" }).resources.flatMap((resource) => resource.operations)).toHaveLength(12);
  });
});

/** v1 route keys a graph legitimately lacks: the operations the graph refuses (no request is ever built for them). */
function refusedRoutes(graph: ReturnType<typeof graphOf>["graph"]): Set<string> {
  return new Set(graph.diagnostics.filter((row) => row.severity === "operation" && row.method && row.path).map((row) => `${row.method!.toUpperCase()} ${row.path}`));
}

/** A v1 parameter entry the graph has no parameter for: a transport header the transport owns, or a location no request carries. */
function notAGraphParam(key: string): boolean {
  const [location, ...rest] = key.split(":");
  const name = rest.join(":");
  if (location === "header" && TRANSPORT_HEADER_NAMES.has(name.toLowerCase())) return true;
  return !["path", "query", "header", "cookie", "formData"].includes(location!);
}

function routeDiff(v1: RouteConstraints, graph: RouteConstraints): string[] {
  const out: string[] = [];
  if (v1.body !== graph.body) out.push(`body: ${JSON.stringify(v1.body)?.slice(0, 80)} -> ${JSON.stringify(graph.body)?.slice(0, 80)}`);
  for (const key of new Set([...v1.params.keys(), ...graph.params.keys()])) {
    if (v1.params.get(key) === graph.params.get(key)) continue;
    if (!graph.params.has(key) && notAGraphParam(key)) continue;
    out.push(`param ${key}`);
  }
  return out;
}

function constraintDiff(v1: SpecConstraints | undefined, graph: SpecConstraints | undefined, refused: Set<string>): string[] {
  if (!v1 || !graph) return v1 === graph ? [] : [`present: ${Boolean(v1)} -> ${Boolean(graph)}`];
  const out: string[] = [];
  if (v1.doc !== graph.doc) out.push("doc");
  for (const route of new Set([...v1.routes.keys(), ...graph.routes.keys()])) {
    const a = v1.routes.get(route);
    const b = graph.routes.get(route);
    if (!b && refused.has(route)) continue;
    if (!a || !b) out.push(`${route}: ${a ? "v1 only" : "graph only"}`);
    else out.push(...routeDiff(a, b).map((line) => `${route} ${line}`));
  }
  return out;
}

describe("legacyConstraints equals v1's side reader", () => {
  for (const { id, file } of specs) {
    it(id, () => {
      const { doc, graph } = graphOf(file);
      expect(constraintDiff(specConstraintsV1(doc.root), legacyConstraints(graph, doc), refusedRoutes(graph))).toEqual([]);
    });
  }
});

function hintsDiff(v1: ExampleHints, graph: ExampleHints, refused: Set<string>): string[] {
  const out: string[] = [];
  const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  for (const route of new Set([...v1.bodies.keys(), ...graph.bodies.keys()])) {
    if (!graph.bodies.has(route) && refused.has(route)) continue;
    if (!sameJson(v1.bodies.get(route), graph.bodies.get(route))) out.push(`body ${route}`);
  }
  for (const name of new Set([...v1.properties.keys(), ...graph.properties.keys()])) {
    const a = [...(v1.properties.get(name) ?? new Map()).entries()].sort(([x], [y]) => x.localeCompare(y));
    const b = [...(graph.properties.get(name) ?? new Map()).entries()].sort(([x], [y]) => x.localeCompare(y));
    if (!sameJson(a, b)) out.push(`properties ${name}`);
  }
  for (const name of new Set([...(v1.objects?.keys() ?? []), ...(graph.objects?.keys() ?? [])])) {
    if (!sameJson(v1.objects?.get(name), graph.objects?.get(name))) out.push(`object ${name}`);
  }
  out.push(...constraintDiff(v1.constraints, graph.constraints, refused).map((line) => `constraints ${line}`));
  return out;
}

describe("legacyExampleHints equals v1's side reader", () => {
  for (const { id, file } of specs) {
    it(id, () => {
      const { doc, graph } = graphOf(file);
      expect(hintsDiff(exampleHintsFromDoc(doc.root), legacyExampleHints(graph, doc)!, refusedRoutes(graph))).toEqual([]);
    });
  }
});

describe("legacy-emit modes", () => {
  it("names every legacy emitter file and gives each the resolved view", () => {
    // shared.ts and docs-helpers.ts (the type printers PR 6 moved out of ts.ts and py-types.ts) hold helpers;
    // modes.ts is this table; adapter.ts (M1) holds the model lookups;
    // reference-values.ts (PR 5) holds the example and seed functions moved out of src/serve.ts, and emits no file.
    const emitters = readdirSync("src/legacy-emit").filter((name) => name.endsWith(".ts") && !["shared.ts", "docs-helpers.ts", "modes.ts", "adapter.ts", "reference-values.ts"].includes(name)).map((name) => name.slice(0, -3)).sort();
    expect(Object.keys(LEGACY_MODES).sort()).toEqual(emitters);
    expect(new Set(Object.values(LEGACY_MODES))).toEqual(new Set(["resolved"]));
  });
});

describe("toLegacyIr with a model", () => {
  it("groups operations by the model's resource nodes and names each by its canonical verb", () => {
    const { graph } = graphOf("examples/harbor/openapi.yaml");
    const keys = [...graph.operations.keys()];
    const [first, second, ...rest] = keys;
    // A hand-built model with only the parts the legacy view reads; planClient builds the real one.
    const model = {
      resources: {
        path: [],
        operations: [],
        children: [
          { path: ["billingAccounts"], operations: [first, second], children: [] },
          { path: ["everything", "else"], operations: rest, children: [] },
        ],
      },
      operations: new Map(keys.map((key, index) => [key, {
        resource: index < 2 ? ["billingAccounts"] : ["everything", "else"],
        canonical: { full: index < 2 ? `billingAccounts.verb${index}` : `everything.else.op${index}` },
      }])),
    } as unknown as ClientModel;
    const api = toLegacyIr(graph, { model });
    expect(api.resources.map((resource) => resource.name)).toEqual(["billing_accounts", "everything_else"]);
    expect(api.resources[0]!.operations.map((op) => op.name)).toEqual(["billing_accounts.verb0", "billing_accounts.verb1"]);
    expect(api.resources[1]!.operations).toHaveLength(keys.length - 2);
    expect(legacyOrigin(api)?.model).toBe(model);
  });
});

describe("the resolved view builds an operation's error bodies when they are read", () => {
  it("builds nothing until a read, keeps the node it built, and gives the same tree in any read order", () => {
    let lazy = 0;
    for (const { id, file } of specs) {
      const { doc, graph } = graphOf(file);
      const ops = (view: ApiIR) => view.resources.flatMap((resource) => resource.operations);
      const first = toLegacyIr(graph, { doc });
      for (const op of ops(first)) {
        for (const status of Object.keys(op.errorBodies ?? {})) {
          // An accessor: the view holds how to build the body, not the body.
          expect(typeof Object.getOwnPropertyDescriptor(op.errorBodies!, status)?.get, `${id} ${op.id} ${status}`).toBe("function");
          lazy += 1;
        }
      }
      // Read last to first in one view and first to last in another: each body is a root of its own, so the
      // order the reads come in does not change a node.
      const reversed = ops(first).reverse().map((op) => Object.entries(op.errorBodies ?? {}).reverse());
      const second = toLegacyIr(graph, { doc });
      const inOrder = ops(second).map((op) => Object.entries(op.errorBodies ?? {}));
      expect(JSON.stringify(reversed.reverse().map((entries) => entries.reverse())), id).toBe(JSON.stringify(inOrder));
      for (const op of ops(second)) {
        for (const [status, body] of Object.entries(op.errorBodies ?? {})) {
          expect(op.errorBodies![status], `${id} ${op.id} ${status}`).toBe(body);
          expect(Object.isFrozen(body)).toBe(true);
        }
      }
    }
    expect(lazy).toBeGreaterThan(50);
  });
});

describe("the legacy view's ir.json length is counted without building the string", () => {
  it("equals JSON.stringify(view, null, 2).length on every fixture view, and stops past the limit", () => {
    for (const sample of [{}, [], [1, undefined, () => 1], { a: undefined, b: [{}], c: "x\n\"y", d: -0, e: Number.NaN, f: true, g: null }, "\u00e9\u2028"]) {
      expect(prettyJsonLength(sample, Number.MAX_SAFE_INTEGER)).toBe(JSON.stringify(sample, null, 2).length);
    }
    for (const { id, file } of specs) {
      const { doc, graph } = graphOf(file);
      const view = toLegacyIr(graph, { doc });
      const length = JSON.stringify(view, null, 2).length;
      expect(prettyJsonLength(view, Number.MAX_SAFE_INTEGER), id).toBe(length);
      if (length > 1_000) expect(prettyJsonLength(view, 1_000), id).toBeGreaterThan(1_000);
    }
  });
});

describe("the modes table picks the one view generation reads", () => {
  it("is resolved until every emitter reads by reference", () => {
    expect(legacyViewMode()).toBe("resolved");
  });
});
