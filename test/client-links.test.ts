// Operation links (design-pr7 4.2, cut C12, stage T0): the list on the exact collection path, the get that reads a
// resource back, the parent get, and for each path input the operation whose result holds its values, by three
// rules only (collection-path, openapi-link, type-id). When no exact producer exists nothing is guessed.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { linkRuleCounts, operationLinks } from "../src/client/links.js";
import type { ClientModel } from "../src/client/model.js";
import { planClient } from "../src/client/plan.js";
import { indexGraph } from "../src/graph/index.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import type { ApiGraph } from "../src/graph/types.js";
import { inputsOf } from "../src/kit/inputs.js";
import type { OperationKey } from "../src/match/key.js";

const ROOT = resolve(".");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-client-links-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let counter = 0;
function plan(spec: object): { graph: ApiGraph; model: ClientModel } {
  const text = JSON.stringify(spec);
  const path = join(scratch, `spec-${(counter += 1)}.json`);
  writeFileSync(path, text);
  const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: path, specText: text });
  const graph = graphOfView(legacyApi(path, { text }));
  return { graph, model: planClient(graph, inputs.client, inputs.lock) };
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object) => ({ "200": { description: "ok", content: { "application/json": { schema } } } });
const path = (name: string, schema: object = { type: "string" }) => ({ name, in: "path", required: true, schema });
const body = (schema: object) => ({ required: true, content: { "application/json": { schema } } });

const SHOP = {
  openapi: "3.0.3",
  info: { title: "Shop", version: "1.0.0" },
  servers: [{ url: "https://api.shop.test" }],
  paths: {
    "/orders": {
      get: { operationId: "ordersList", responses: json({ type: "array", items: ref("Order") }) },
      post: { operationId: "ordersCreate", requestBody: body(ref("OrderInput")), responses: json(ref("Order")) },
    },
    "/orders/{order_id}": {
      get: { operationId: "ordersGet", parameters: [path("order_id")], responses: json(ref("Order")) },
      patch: { operationId: "ordersUpdate", parameters: [path("order_id")], requestBody: body(ref("OrderInput")), responses: json(ref("Order")) },
      delete: { operationId: "ordersDelete", parameters: [path("order_id")], responses: { "204": { description: "gone" } } },
    },
    // The parameter is spelled differently here: templates compare with their names erased.
    "/orders/{orderId}/items": { get: { operationId: "itemsList", parameters: [path("orderId")], responses: json({ type: "array", items: ref("Item") }) } },
    "/orders/{order_id}/items/{item_id}": { get: { operationId: "itemsGet", parameters: [path("order_id"), path("item_id")], responses: json(ref("Item")) } },
    // No list on /archive: only the type rule can feed it, and one list returns Order items.
    "/archive/{archived_id}": { get: { operationId: "archiveGet", parameters: [path("archived_id")], responses: json(ref("Order")) } },
    // Two lists return Note items, so no type-id feed is guessed for a note get without a collection.
    "/notes": { get: { operationId: "notesList", responses: json({ type: "array", items: ref("Note") }) } },
    "/drafts": { get: { operationId: "draftsList", responses: json({ type: "array", items: ref("Note") }) } },
    "/pinned/{note_id}": { get: { operationId: "pinnedGet", parameters: [path("note_id")], responses: json(ref("Note")) } },
  },
  components: {
    schemas: {
      Order: { type: "object", required: ["id"], properties: { id: { type: "string" }, total: { type: "integer" } } },
      OrderInput: { type: "object", properties: { total: { type: "integer" } } },
      Item: { type: "object", properties: { id: { type: "string" } } },
      Note: { type: "object", properties: { id: { type: "string" } } },
    },
  },
};

describe("operationLinks", () => {
  const { graph, model } = plan(SHOP);
  const links = model.links;
  const of = (key: string) => links.get(key as OperationKey)!;

  it("links items to their list and their get by the exact collection path", () => {
    expect(of("GET /orders/{order_id}")).toEqual({ list: "GET /orders", feeds: [{ field: "path:order_id", from: "GET /orders", itemPath: ["id"], rule: "collection-path" }] });
    expect(of("PATCH /orders/{order_id}").get).toBe("GET /orders/{order_id}");
    expect(of("PATCH /orders/{order_id}").list).toBe("GET /orders");
    expect(of("DELETE /orders/{order_id}").get).toBe("GET /orders/{order_id}");
    expect(of("POST /orders").get).toBe("GET /orders/{order_id}");
    expect(of("POST /orders").list).toBe("GET /orders");
    expect(of("GET /orders").get).toBe("GET /orders/{order_id}");
    expect(of("GET /orders").list).toBeUndefined();
  });

  it("finds the parent get and feeds a nested path input from the parent's list", () => {
    const items = of("GET /orders/{order_id}/items/{item_id}");
    expect(items.parent).toBe("GET /orders/{order_id}");
    expect(items.list).toBe("GET /orders/{orderId}/items");
    expect(items.feeds).toEqual([
      { field: "path:order_id", from: "GET /orders", itemPath: ["id"], rule: "collection-path" },
      { field: "path:item_id", from: "GET /orders/{orderId}/items", itemPath: ["id"], rule: "collection-path" },
    ]);
    expect(of("GET /orders/{orderId}/items").feeds).toEqual([{ field: "path:orderId", from: "GET /orders", itemPath: ["id"], rule: "collection-path" }]);
  });

  it("feeds a get's identity by its type only when exactly one list returns that type", () => {
    expect(of("GET /archive/{archived_id}").feeds).toEqual([{ field: "path:archived_id", from: "GET /orders", itemPath: ["id"], rule: "type-id" }]);
    expect(of("GET /pinned/{note_id}").feeds).toEqual([]);
    expect(of("GET /pinned/{note_id}").list).toBeUndefined();
  });

  it("reads declared OpenAPI links when a caller passes them", () => {
    const declared = new Map([["POST /orders" as OperationKey, [{ target: "GET /pinned/{note_id}" as OperationKey, parameters: { note_id: "$response.body#/note/id" } }]]]);
    const withLinks = operationLinks(graph, indexGraph(graph), model.operations, declared);
    expect(withLinks.get("GET /pinned/{note_id}" as OperationKey)!.feeds).toEqual([{ field: "path:note_id", from: "POST /orders", itemPath: ["note", "id"], rule: "openapi-link" }]);
    // A header expression names no body value: nothing is linked.
    const header = new Map([["POST /orders" as OperationKey, [{ target: "GET /pinned/{note_id}" as OperationKey, parameters: { note_id: "$response.header.Location" } }]]]);
    expect(operationLinks(graph, indexGraph(graph), model.operations, header).get("GET /pinned/{note_id}" as OperationKey)!.feeds).toEqual([]);
  });

  it("counts feeds per rule", () => {
    const counts = linkRuleCounts(links);
    expect(counts["type-id"]).toBe(1);
    expect(counts["openapi-link"]).toBe(0);
    expect(counts["collection-path"]).toBe(6);
  });
});
