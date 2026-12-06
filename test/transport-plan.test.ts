import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { clientConfigOf, planClient, type ClientConfig } from "../src/client/plan.js";
import { transportPlan } from "../src/client/transport.js";
import { openApi } from "../src/graph/lower.js";
import type { ApiGraph, EventDelivery } from "../src/graph/types.js";
import { parseSdkConfig } from "../src/emit/config.js";
import { loadProjectFile } from "../src/project.js";

const ROOT = join(import.meta.dirname, "..");
const config = (sdk?: ClientConfig["sdk"]): ClientConfig => ({ ...clientConfigOf(undefined), ...(sdk ? { sdk } : {}) });
const graphOf = (text: string, options: Parameters<typeof openApi>[1] = {}): ApiGraph => openApi("inline.yaml", { text, ...options }).graph;

/** An Anthropic-style API: every operation sends `anthropic-version` with one value, and responses carry `request-id`. */
const VERSIONED = `openapi: 3.1.0
info: { title: Messages API, version: "1" }
servers: [{ url: https://api.example.com }]
components:
  parameters:
    Version: { name: anthropic-version, in: header, required: true, schema: { type: string, enum: ["2023-06-01"] } }
  headers:
    RequestId: { schema: { type: string } }
paths:
  /v1/messages:
    post:
      operationId: createMessage
      parameters: [{ $ref: "#/components/parameters/Version" }]
      requestBody: { content: { application/json: { schema: { type: object, properties: { model: { type: string } } } } } }
      responses:
        "200":
          description: ok
          headers: { request-id: { $ref: "#/components/headers/RequestId" }, x-github-request-id: { schema: { type: string } } }
          content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } }
  /v1/models:
    get:
      operationId: listModels
      parameters: [{ $ref: "#/components/parameters/Version" }]
      responses:
        "200":
          description: ok
          headers: { X-Acme-Request-Id: { schema: { type: string } } }
          content: { application/json: { schema: { type: object, properties: { data: { type: array, items: { type: string } } } } } }
`;

const PLAIN = `openapi: 3.1.0
info: { title: Plain, version: "1" }
servers: [{ url: https://plain.example.com }]
paths:
  /things:
    get:
      operationId: listThings
      responses: { "200": { description: ok, content: { application/json: { schema: { type: array, items: { type: string } } } } } }
`;

const WEBHOOKS = `openapi: 3.1.0
info: { title: Hooks, version: "1" }
servers: [{ url: https://hooks.example.com }]
paths:
  /things:
    get:
      operationId: listThings
      responses: { "200": { description: ok } }
webhooks:
  thing.created:
    post:
      requestBody: { content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } }
      responses: { "200": { description: ok } }
`;

describe("transportPlan", () => {
  test("an Anthropic-style version header every operation sends is lifted to a client option", () => {
    const graph = graphOf(VERSIONED);
    const model = planClient(graph, config());
    expect(model.transport.apiVersion).toEqual({ header: "anthropic-version", value: "2023-06-01", source: "declared" });
  });

  test("response headers that name a request id are found, lower-cased, in order, then config", () => {
    const graph = graphOf(VERSIONED);
    const model = planClient(graph, config({ requestIdHeaders: ["X-Trace-Request-Id"] }));
    expect(model.transport.requestIdHeaders).toEqual(["request-id", "x-github-request-id", "x-acme-request-id", "x-trace-request-id"]);
  });

  test("sdk.apiVersion: false turns the lift off, and an explicit value wins over the declared one", () => {
    const graph = graphOf(VERSIONED);
    expect(planClient(graph, config({ apiVersion: false })).transport.apiVersion).toBeUndefined();
    expect(planClient(graph, config({ apiVersion: { header: "X-Version", value: "9" } })).transport.apiVersion).toEqual({ header: "X-Version", value: "9", source: "config" });
  });

  test("standard-webhooks: from a delivery that declares the webhook-* headers, and from a project signature", () => {
    const graph = graphOf(WEBHOOKS);
    const identity = planClient(graph, config()).identity;
    expect(transportPlan(graph, config(), identity).webhooks).toBeUndefined();
    const delivery = graph.events.deliveries[0]!;
    const withHeaders: EventDelivery = Object.assign({}, delivery, { headers: ["webhook-id", "webhook-timestamp", "webhook-signature"] });
    const declared: ApiGraph = { ...graph, events: { ...graph.events, deliveries: [withHeaders] } };
    expect(transportPlan(declared, config(), identity).webhooks).toEqual({
      scheme: "standard-webhooks",
      payload: "{id}.{timestamp}.{body}",
      secretEnv: `${identity.envPrefix}_WEBHOOK_SECRET`,
      source: "declared",
    });
    const signed = graphOf(WEBHOOKS, {
      webhookSignature: { algorithm: "hmac-sha256", header: "webhook-signature", timestampHeader: "webhook-timestamp", signedPayload: "{id}.{timestamp}.{body}", toleranceSeconds: 300, secretEnv: "HOOKS_SECRET" },
    });
    expect(transportPlan(signed, config(), identity).webhooks).toMatchObject({ scheme: "standard-webhooks", secretEnv: "HOOKS_SECRET", source: "config" });
    const hmac = graphOf(WEBHOOKS, {
      webhookSignature: { algorithm: "hmac-sha256", header: "X-Signature", timestampHeader: "X-Timestamp", prefix: "sha256=", signedPayload: "{timestamp}.{body}", toleranceSeconds: 300, secretEnv: "HOOKS_SECRET" },
    });
    expect(transportPlan(hmac, config(), identity).webhooks).toMatchObject({ scheme: "hmac-sha256", signatureHeader: "X-Signature", timestampHeader: "X-Timestamp", prefix: "sha256=", toleranceS: 300 });
    // hmac-sha512 with its own prefix and tolerance is planned, not dropped: the kit's verifier is configured from it.
    const sha512 = graphOf(WEBHOOKS, {
      webhookSignature: { algorithm: "hmac-sha512", header: "X-Signature", timestampHeader: "X-Timestamp", prefix: "v1=", signedPayload: "{timestamp}.{body}", toleranceSeconds: 60, secretEnv: "HOOKS_SECRET" },
    });
    expect(transportPlan(sha512, config(), identity).webhooks).toEqual({
      scheme: "hmac-sha512", signatureHeader: "X-Signature", timestampHeader: "X-Timestamp", encoding: "hex", prefix: "v1=", toleranceS: 60,
      payload: "{timestamp}.{body}", secretEnv: "HOOKS_SECRET", source: "config",
    });
  });

  test("a spec with none of these gets the defaults and no lifted header", () => {
    const graph = graphOf(PLAIN);
    const model = planClient(graph, config());
    expect(model.transport).toEqual({
      baseUrl: "https://plain.example.com",
      requestIdHeaders: [],
      platformHeaders: true,
      streamDialect: "default",
      errorCodes: [],
      logEnv: `${model.identity.envPrefix}_LOG`,
      defaultAuth: [],
    });
  });

  test("planClient output is unchanged for specs with none of these: only the transport key is new and no type gets input names", () => {
    for (const example of ["examples/harbor/openapi.yaml", "examples/widget/openapi.yaml"]) {
      const spec = join(ROOT, example);
      const graph = openApi(spec, { text: readFileSync(spec, "utf8") }).graph;
      const model = planClient(graph, clientConfigOf(undefined));
      expect(Object.keys(model).sort()).toEqual(["context", "format", "goldenPath", "graph", "identity", "ledger", "links", "operations", "resources", "style", "transport", "types"]);
      for (const symbol of model.types.values()) {
        expect(Object.keys(symbol).every((key) => ["id", "names", "usage", "sameAs", "inputNames"].includes(key))).toBe(true);
      }
      // The serialized model minus the new field is the same whether or not the sdk block is present and empty.
      const serialize = (value: unknown): string => JSON.stringify(value, (key, inner: unknown) => {
        if (key === "transport") return undefined;
        if (inner instanceof Map) return [...inner.entries()];
        return inner;
      });
      expect(serialize(planClient(graph, { ...clientConfigOf(undefined), sdk: { platformHeaders: false, streamDialect: "openai" } }))).toBe(serialize(model));
    }
  });
});

describe("the sdk: block", () => {
  test("parseSdkConfig reads every key and refuses unknown ones and wrong types", () => {
    expect(parseSdkConfig({ apiVersion: false, platformHeaders: false, streamDialect: "anthropic", otel: true, tests: false })).toEqual({ apiVersion: false, platformHeaders: false, streamDialect: "anthropic", otel: true, tests: false });
    expect(parseSdkConfig({ apiVersion: { header: "X-Version", value: "2" }, requestIdHeaders: ["x-req"] })).toEqual({ apiVersion: { header: "X-Version", value: "2" }, requestIdHeaders: ["x-req"] });
    expect(parseSdkConfig(undefined)).toBeUndefined();
    expect(() => parseSdkConfig({ colour: "red" })).toThrow(/unknown key: colour/);
    expect(() => parseSdkConfig({ streamDialect: "grpc" })).toThrow(/streamDialect/);
    expect(() => parseSdkConfig({ otel: "yes" })).toThrow(/otel/);
  });

  test("lockstep.yaml sdk: reaches the planner through clientConfigOf", () => {
    const project = loadProjectFile(join(ROOT, "examples/harbor/lockstep.yaml"));
    const withSdk = { ...project, sdk: { apiVersion: { header: "Harbor-Version", value: "2026-01-01" } } };
    const spec = join(ROOT, "examples/harbor/openapi.yaml");
    const graph = openApi(spec, { text: readFileSync(spec, "utf8") }).graph;
    expect(planClient(graph, clientConfigOf(withSdk)).transport.apiVersion).toEqual({ header: "Harbor-Version", value: "2026-01-01", source: "config" });
  });
});

const SPLIT = `openapi: 3.1.0
info: { title: Orders, version: "1" }
servers: [{ url: https://orders.example.com }]
components:
  securitySchemes:
    oauth: { type: oauth2, flows: { clientCredentials: { tokenUrl: https://orders.example.com/oauth/token, scopes: { "orders:read": read } } } }
  schemas:
    Order:
      type: object
      properties:
        id: { type: string, readOnly: true }
        amount: { type: integer }
    OrderParams: { type: object, properties: { x: { type: string } } }
    Error:
      type: object
      properties:
        error: { type: object, properties: { code: { type: string, enum: [card_declined, rate_limited] }, message: { type: string } } }
security: [{ oauth: ["orders:read"] }]
paths:
  /orders:
    post:
      operationId: createOrder
      requestBody: { content: { application/json: { schema: { $ref: "#/components/schemas/Order" } } } }
      responses:
        "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Order" } } } }
        "402": { description: declined, content: { application/json: { schema: { $ref: "#/components/schemas/Error" } } } }
    put:
      operationId: putParams
      requestBody: { content: { application/json: { schema: { $ref: "#/components/schemas/OrderParams" } } } }
      responses: { "204": { description: ok } }
`;

describe("input type names, OAuth and error codes", () => {
  test("a type used both ways with a readOnly field gets an input name; a taken Params name falls to Input", () => {
    const graph = graphOf(SPLIT);
    const model = planClient(graph, config());
    const order = [...model.types.values()].find((symbol) => symbol.names.ts?.name === "Order")!;
    expect(order.usage).toEqual(expect.arrayContaining(["input", "output"]));
    expect(order.inputNames?.ts?.name).toBe("OrderInput");
    expect(order.inputNames?.go?.name).toBe("OrderInput");
    const params = [...model.types.values()].find((symbol) => symbol.names.ts?.name === "OrderParams")!;
    expect(params.inputNames).toBeUndefined();
  });

  test("an error body whose code is a string enum gives one error code plan per value, named per target", () => {
    const model = planClient(graphOf(SPLIT), config());
    expect(model.transport.errorCodes.map((row) => [row.code, row.names.ts?.name, row.names.python?.name, row.names.go?.name, row.statuses])).toEqual([
      ["card_declined", "CardDeclinedError", "CardDeclinedError", "CardDeclinedError", [402]],
      ["rate_limited", "RateLimitedError", "RateLimitedError", "RateLimitedError", [402]],
    ]);
  });

  test("a client-credentials scheme in use gives the OAuth plan with env names from the prefix", () => {
    const model = planClient(graphOf(SPLIT), config());
    expect(model.transport.oauth).toEqual({
      scheme: "oauth",
      tokenUrl: "https://orders.example.com/oauth/token",
      scopes: ["orders:read"],
      clientIdEnv: `${model.identity.envPrefix}_CLIENT_ID`,
      clientSecretEnv: `${model.identity.envPrefix}_CLIENT_SECRET`,
    });
  });
});

describe("stream errors in data", () => {
  const streamSpec = (eventFields: string): string => `openapi: 3.1.0
info: { title: Events, version: "1" }
servers: [{ url: https://api.example.com }]
paths:
  /v1/events:
    get:
      operationId: listEvents
      responses:
        "200":
          description: ok
          content:
            text/event-stream:
              schema: { type: object, properties: { ${eventFields} } }
`;

  test("an event that declares an error member is data, so the dialect reads no in-data error", () => {
    const graph = graphOf(streamSpec("type: { type: string }, error: { type: object, properties: { type: { type: string } } }"));
    const identity = planClient(graph, config()).identity;
    expect(transportPlan(graph, config(), identity).eventFieldsShadowingErrors).toEqual(["error"]);
    expect(transportPlan(graph, config(parseSdkConfig({ streamDialect: "default" })), identity).eventFieldsShadowingErrors).toBeUndefined();
  });

  test("events without an error member keep the dialect's in-data error", () => {
    const graph = graphOf(streamSpec("type: { type: string }, data: { type: string }"));
    expect(transportPlan(graph, config(), planClient(graph, config()).identity).eventFieldsShadowingErrors).toBeUndefined();
  });
});
