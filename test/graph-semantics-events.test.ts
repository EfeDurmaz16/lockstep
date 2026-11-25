import { describe, expect, it } from "vitest";
import type { WebhookSignature } from "../src/ir.js";
import type { NodeCursor } from "../src/source/cursor.js";
import { loadApi } from "../src/source/load.js";
import { lowerEvents } from "../src/graph/semantics/events.js";
import type { TypeDecl, TypeId, TypeSite, TypeTable, Use } from "../src/graph/types.js";

/** The real table is built elsewhere; this one records each use and answers a ref named after the site or the component. */
function recordingTable(): TypeTable & { calls: { pointer: string; site: TypeSite }[] } {
  const calls: { pointer: string; site: TypeSite }[] = [];
  return {
    calls,
    diagnostics: [],
    declareComponents() {},
    use(cursor: NodeCursor, site: TypeSite): Use {
      calls.push({ pointer: cursor.pointer, site });
      const ref = cursor.take<string>("$ref");
      const id = (ref?.startsWith("#/components/schemas/") ? `c:${ref.slice("#/components/schemas/".length)}` : `i:${site.owner}/${site.steps.join("/")}`) as TypeId;
      return { id, nullable: false, origin: cursor.pointer };
    },
    finish: () => new Map<TypeId, TypeDecl>(),
  };
}

const signature: WebhookSignature = {
  algorithm: "hmac-sha256",
  header: "X-Signature",
  timestampHeader: "X-Timestamp",
  signedPayload: "{timestamp}.{body}",
  toleranceSeconds: 300,
  secretEnv: "ACME_WEBHOOK_SECRET",
};

const spec = {
  openapi: "3.1.0",
  info: { title: "t", version: "1" },
  components: {
    schemas: { Order: { type: "object", properties: { id: { type: "string" } } } },
    pathItems: { Refunded: { post: { summary: "A refund settled", requestBody: { $ref: "#/components/requestBodies/RefundBody" } } } },
    requestBodies: { RefundBody: { content: { "application/json": { schema: { type: "object", properties: { amount: { type: "integer" } } } } } } },
  },
  webhooks: {
    "order.created": {
      put: { requestBody: { content: { "application/json": { schema: { type: "object" } } } } },
      post: { description: "An order was placed", requestBody: { content: { "text/plain": { schema: { type: "string" } }, "application/json": { schema: { $ref: "#/components/schemas/Order" } } } } },
    },
    "refund.settled": { $ref: "#/components/pathItems/Refunded" },
    ping: { post: {} },
  },
  paths: {
    "/subscriptions": {
      post: {
        operationId: "subscribe",
        responses: { "201": { description: "ok" } },
        callbacks: {
          onData: { "{$request.body#/callbackUrl}": { post: { requestBody: { content: { "application/json": { schema: { type: "object" } } } } } } },
          onState: { "{$request.body#/stateUrl}": { post: { requestBody: { content: { "application/json": { schema: { type: "object" } } } } }, delete: {} } },
        },
      },
    },
  },
};

describe("lowerEvents", () => {
  const doc = loadApi("spec.json", { text: JSON.stringify(spec) });

  it("lowers each webhook once, at its first method, and types the JSON body through the table", () => {
    const table = recordingTable();
    const catalog = lowerEvents(doc, table);
    const webhooks = catalog.deliveries.filter((delivery) => delivery.source === "webhooks");
    expect(webhooks).toEqual([
      {
        name: "order.created",
        method: "post",
        body: { id: "c:Order", nullable: false, origin: "#/webhooks/order.created/post/requestBody/content/application~1json/schema" },
        source: "webhooks",
        doc: { description: "An order was placed" },
        pointer: "#/webhooks/order.created/post",
      },
      {
        name: "refund.settled",
        method: "post",
        body: { id: "i:e:refund.settled/event", nullable: false, origin: "#/components/requestBodies/RefundBody/content/application~1json/schema" },
        source: "webhooks",
        doc: { summary: "A refund settled" },
        pointer: "#/components/pathItems/Refunded/post",
      },
      {
        name: "ping",
        method: "post",
        body: { scalar: { kind: "unknown", reason: "the delivery declares no body schema" }, nullable: false, origin: "#/webhooks/ping/post" },
        source: "webhooks",
        pointer: "#/webhooks/ping/post",
      },
    ]);
    expect(table.calls[0]!.site).toEqual({ owner: "e:order.created", steps: ["event"], role: "event", words: ["order.created"] });
    expect(catalog.signature).toBeUndefined();
  });

  it("lowers callbacks as deliveries named after the operation and the callback", () => {
    const catalog = lowerEvents(doc, recordingTable(), signature);
    const callbacks = catalog.deliveries.filter((delivery) => delivery.source === "callback");
    expect(callbacks.map((delivery) => [delivery.name, delivery.method, delivery.pointer])).toEqual([
      ["subscribe.onData", "post", "#/paths/~1subscriptions/post/callbacks/onData/{$request.body#~1callbackUrl}/post"],
      ["subscribe.onState POST {$request.body#/stateUrl}", "post", "#/paths/~1subscriptions/post/callbacks/onState/{$request.body#~1stateUrl}/post"],
      ["subscribe.onState DELETE {$request.body#/stateUrl}", "delete", "#/paths/~1subscriptions/post/callbacks/onState/{$request.body#~1stateUrl}/delete"],
    ]);
    expect(callbacks[0]!.body).toMatchObject({ id: "i:e:subscribe.onData/event" });
    expect(callbacks[2]!.body).toMatchObject({ scalar: { kind: "unknown" } });
  });

  it("carries the signature only from the option, never from the document", () => {
    expect(lowerEvents(doc, recordingTable(), signature).signature).toBe(signature);
    expect(lowerEvents(loadApi("s.json", { text: JSON.stringify({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: {} }) }), recordingTable())).toEqual({ deliveries: [] });
  });
});
