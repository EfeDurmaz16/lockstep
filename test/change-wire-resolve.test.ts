import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { groupCauses } from "../src/change/wire/group.js";
import { nativeWire } from "../src/change/wire/native.js";
import type { OasdiffRow } from "../src/change/wire/oasdiff.js";
import { resolveRows, type ResolveContext } from "../src/change/wire/resolve.js";
import { NATIVE_RULES } from "../src/change/wire/rules.js";
import { openApi } from "../src/graph/lower.js";

const FIX = join(import.meta.dirname, "fixtures/change");
const SPECS = join(FIX, "oasdiff/specs");
const PIN = join(FIX, "oasdiff-pin");

function text(path: string): string {
  const bytes = readFileSync(path);
  return (path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8");
}

function loaded(name: string, path: string) {
  return openApi(name, { text: text(path) });
}

function contextOf(basePath: string, headPath: string): ResolveContext {
  const base = loaded("base.yaml", basePath);
  const head = loaded("head.yaml", headPath);
  return { base: base.index, head: head.index, baseDoc: base.doc, headDoc: head.doc };
}

function rows(path: string): OasdiffRow[] {
  return JSON.parse(text(path)) as OasdiffRow[];
}

const SINGLES = readdirSync(join(PIN, "singles"))
  .map((name) => name.replace(/\.oasdiff\.json$/, ""))
  .sort();

describe("Intercom 2.14 to 2.16 (pinned oasdiff rows)", () => {
  let context: ResolveContext;
  let changelog: OasdiffRow[];
  beforeAll(() => {
    context = contextOf(join(PIN, "intercom/2.14.yaml.gz"), join(PIN, "intercom/2.16.yaml.gz"));
    changelog = rows(join(PIN, "intercom/changelog.json.gz"));
  }, 60_000);

  it("joins every row that names an operation, parses every row, and points at a line", () => {
    const resolved = resolveRows(changelog, context);
    const withOperation = changelog.filter((row) => row.operation && row.path).length;
    const joined = resolved.changes.filter((change) => change.operationKey).length;
    const owned = resolved.changes.filter((change) => change.owner).length;
    const lined = resolved.changes.filter((change) => change.at?.line !== undefined).length;
    const ownable = resolved.changes.filter((change) => change.location.in === "body" || change.location.in === "response").length;
    console.log(`intercom: ${changelog.length} rows, ${withOperation} with an operation, ${joined} joined, ${resolved.unparsed} unparsed, ${owned} of ${ownable} body or response rows have an owner, ${lined} have a line`);
    expect(resolved.unjoined).toBe(0);
    expect(joined).toBe(withOperation);
    expect(resolved.unparsed).toBe(0);
    expect(resolved.changes.length).toBe(changelog.length);
    expect(owned / ownable).toBeGreaterThan(0.9);
    expect(lined / resolved.changes.length).toBeGreaterThan(0.9);
  }, 60_000);

  it("groups the rows into at most 260 causes, reach checked against the closures", () => {
    const { changes } = resolveRows(changelog, context);
    const causes = groupCauses(changes, context);
    const errorCauses = causes.filter((cause) => cause.level === "error").length;
    const widest = Math.max(...causes.map((cause) => cause.rows.length));
    console.log(`intercom: ${changes.length} rows -> ${causes.length} causes (${errorCauses} at error); widest cause holds ${widest} rows`);
    expect(causes.length).toBeLessThanOrEqual(260);
    expect(causes.reduce((sum, cause) => sum + cause.rows.length, 0)).toBe(changes.length);
    for (const cause of causes) {
      expect(cause.id).toMatch(/^wc_[0-9a-f]{12}$/);
      expect(cause.finding).toMatch(/^lsf_[0-9a-f]{16}$/);
      if (cause.owner) {
        for (const op of cause.operations) {
          const reach = cause.direction === "request" ? context.head.requestClosure(op) : context.head.responseClosure(op);
          const baseReach = context.base.graph.operations.has(op) ? (cause.direction === "request" ? context.base.requestClosure(op) : context.base.responseClosure(op)) : new Set();
          expect(reach.has(cause.owner.type) || baseReach.has(cause.owner.type) || cause.direction === "none").toBe(true);
        }
      }
    }
    // A field changed on a shared component is one cause across the operations that use it.
    expect(causes.some((cause) => cause.owner?.type.startsWith("c:") && cause.operations.length > 1)).toBe(true);
  }, 60_000);
});

describe("the Acme pair and the 40 singles", () => {
  it("resolves the Acme pair: every row joined and parsed, removals walked on the base side", () => {
    const context = contextOf(join(SPECS, "acme-v1.yaml"), join(SPECS, "acme-v2.yaml"));
    const changelog = rows(join(PIN, "acme.oasdiff.json"));
    const resolved = resolveRows(changelog, context);
    expect(resolved.unjoined).toBe(0);
    expect(resolved.unparsed).toBe(0);
    const causes = groupCauses(resolved.changes, context);
    console.log(`acme: ${changelog.length} rows -> ${causes.length} causes`);
    expect(causes.length).toBeLessThanOrEqual(changelog.length);
    const removed = resolved.changes.find((change) => change.rule === "api-path-removed-without-deprecation");
    expect(removed?.at?.side).toBe("base");
    const param = resolved.changes.find((change) => change.location.in === "param");
    expect(param?.location).toMatchObject({ in: "param", where: expect.stringMatching(/path|query|header|cookie/) });
  });

  it("reports what the native differ detects on each single, with --engine native", () => {
    const base = loaded("acme-v1.yaml", join(SPECS, "acme-v1.yaml"));
    let detected = 0;
    let oasdiffDetected = 0;
    const missed: string[] = [];
    for (const id of SINGLES) {
      const head = loaded(`${id}.yaml`, join(SPECS, `${id}.yaml`));
      const native = nativeWire(base.index, head.index, "all");
      const engine = rows(join(PIN, "singles", `${id}.oasdiff.json`));
      if (engine.length) oasdiffDetected += 1;
      if (native.length) detected += 1;
      else missed.push(id);
      for (const change of native) {
        expect(change.source).toBe("native");
        expect(NATIVE_RULES.has(change.rule)).toBe(true);
        expect(change.text).not.toMatch(/%[sv]/);
        expect(change.fingerprint).toMatch(/^[0-9a-f]{12}$/);
      }
    }
    console.log(`native on the ${SINGLES.length} singles: ${detected} detected (oasdiff ${oasdiffDetected}); missed ${missed.join(" ")}`);
    expect(SINGLES.length).toBe(40);
    expect(detected).toBeGreaterThan(0);
  }, 120_000);

  it("finds nothing on identical graphs, in either family set", () => {
    const one = loaded("a.yaml", join(SPECS, "acme-v1.yaml"));
    const two = loaded("b.yaml", join(SPECS, "acme-v1.yaml"));
    expect(nativeWire(one.index, two.index, "all")).toEqual([]);
    expect(nativeWire(one.index, two.index, "always")).toEqual([]);
  });

  it("keeps the always families beside oasdiff and drops the fallback ones", () => {
    const base = loaded("acme-v1.yaml", join(SPECS, "acme-v1.yaml"));
    const head = loaded("acme-v2.yaml", join(SPECS, "acme-v2.yaml"));
    const all = nativeWire(base.index, head.index, "all");
    const always = nativeWire(base.index, head.index, "always");
    expect(all.length).toBeGreaterThan(always.length);
    for (const change of always) expect(change.rule).toMatch(/^lockstep\/(event|style|operation-id|dispatch|pagination)\./);
  });
});

describe("native always families on planted edits", () => {
  const BASE = `openapi: 3.1.0
info: {title: t, version: "1"}
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - {name: tags, in: query, schema: {type: array, items: {type: string}}, style: form, explode: true}
      responses:
        "200": {description: ok, content: {application/json: {schema: {type: object, properties: {id: {type: string}}}}}}
webhooks:
  item.created:
    post:
      requestBody: {content: {application/json: {schema: {type: object, required: [id], properties: {id: {type: string}, kind: {type: string, enum: [a, b]}}}}}}
      responses: {"200": {description: ok}}
`;
  it("reports a style change, an operation id change and event payload changes", () => {
    const head = BASE.replace("explode: true", "explode: false").replace("operationId: listItems", "operationId: itemsList").replace("required: [id], ", "").replace("enum: [a, b]", "enum: [a, b, c]");
    const base = openApi("base.yaml", { text: BASE });
    const next = openApi("head.yaml", { text: head });
    const rules = nativeWire(base.index, next.index, "always").map((change) => change.rule).sort();
    expect(rules).toEqual(["lockstep/event.enum-value-added", "lockstep/event.property-became-optional", "lockstep/operation-id.changed", "lockstep/style.param-style-changed"]);
    const event = nativeWire(base.index, next.index, "always").find((change) => change.rule === "lockstep/event.enum-value-added")!;
    expect(event.location).toEqual({ in: "event", name: "item.created" });
    expect(event.text).toBe("added the new `c` enum value to the property `kind` of the payload of the event `item.created`");
  });
});

// Ported from the deleted test/impact-graph.test.ts: a schema change is attributed to the operations whose request
// or response reaches the schema, read from the graph (nesting, bodies, error bodies), never by a name search.
describe("native attribution of a component change", () => {
  const ok = (schema: unknown) => ({ description: "ok", content: { "application/json": { schema } } });
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const shop = (order: Record<string, unknown>): string => JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Shop", version: "1" },
    paths: {
      "/orders": {
        get: { operationId: "listOrders", responses: { "200": ok({ type: "array", items: ref("Order") }) } },
        post: { operationId: "createOrder", requestBody: { content: { "application/json": { schema: ref("Order") } } }, responses: { "201": { description: "created" } } },
      },
      "/invoices/{id}": { get: { operationId: "getInvoice", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": ok(ref("Invoice")) } } },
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
    components: { schemas: { Order: order, Invoice: { type: "object", properties: { order: ref("Order") } }, OrderItem: { type: "object", properties: { sku: { type: "string" } } } } },
  });

  it("names the operations whose request or response reaches the schema, through nesting, bodies and error bodies", () => {
    const base = openApi("base.json", { text: shop({ type: "object", required: ["id"], properties: { id: { type: "string" }, total: { type: "integer" } } }) });
    const head = openApi("head.json", { text: shop({ type: "object", required: ["id", "currency"], properties: { id: { type: "string" }, total: { type: "integer" }, currency: { type: "string" } } }) });
    const context: ResolveContext = { base: base.index, head: head.index, baseDoc: base.doc, headDoc: head.doc };
    const causes = groupCauses(nativeWire(base.index, head.index, "all"), context).filter((cause) => cause.owner?.type === "c:Order" && cause.owner.path.join(".") === "currency");
    const by = (direction: string) => causes.filter((cause) => cause.direction === direction).flatMap((cause) => cause.operations).sort();
    expect(by("response")).toEqual(["GET /invoices/{id}", "GET /orders", "POST /refunds"]);
    expect(by("request")).toEqual(["POST /orders"]);
  });
});
