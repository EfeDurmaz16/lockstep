import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { seededIds } from "./helpers/reference.js";
import { exampleValue, seedRecord, shapeSuccess } from "../src/legacy-emit/reference-values.js";
import { startReferenceServer } from "../src/serve.js";
import { specWireFindings } from "../src/spec-wire.js";

describe("reference server", () => {
  it("serves Harbor list, create, get, and 401 without a token", async () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    try {
      const denied = await fetch(`${server.url}/v1/customers`);
      expect(denied.status).toBe(401);
      const headers = { authorization: `Bearer ${server.token}` };
      const list = await fetch(`${server.url}/v1/customers`, { headers }).then((r) => r.json()) as { id: string }[];
      expect(list).toHaveLength(3);
      expect(new Set(list.map((row) => row.id)).size).toBe(3);
      const created = await fetch(`${server.url}/v1/customers`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ email: "new@example.com", name: "New" }),
      });
      expect(created.status).toBe(201);
      const body = await created.json() as { id: string; email: string };
      const got = await fetch(`${server.url}/v1/customers/${body.id}`, { headers }).then((r) => r.json()) as { email: string };
      expect(got.email).toBe("new@example.com");
      const badStatus = await fetch(`${server.url}/v1/orders`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ customer_id: list[0]!.id, status: "not-a-status" }),
      });
      // Harbor declares no 4xx for this operation, so the stand-in answers the plain 400 of a request that breaks the spec.
      expect(badStatus.status).toBe(400);
    } finally {
      await server.close();
    }
  });

  it("accepts an apiKey header when the spec declares one", async () => {
    const ir = parseOpenApi(
      "apikey",
      readFileSync(resolve("experiments/generation/fixtures/apikey-header.yaml"), "utf8"),
    );
    const server = await startReferenceServer(ir);
    try {
      const denied = await fetch(`${server.url}/items`);
      expect(denied.status).toBe(401);
      const bearer = await fetch(`${server.url}/items`, { headers: { authorization: `Bearer ${server.token}` } });
      expect(bearer.status).toBe(401);
      const ok = await fetch(`${server.url}/items`, { headers: { "x-api-key": server.token } });
      expect(ok.status).toBe(200);
    } finally {
      await server.close();
    }
  });

  it("does not apply a query api key as a list filter", async () => {
    const ir = parseOpenApi(
      "query-apikey",
      `openapi: 3.0.3
info: { title: Query API Key, version: "1" }
components:
  securitySchemes:
    ApiKey:
      type: apiKey
      in: query
      name: api_key
security:
  - ApiKey: []
paths:
  /items:
    get:
      operationId: listItems
      responses:
        "200":
          description: items
          content:
            application/json:
              schema:
                type: array
                items:
                  type: object
                  required: [id]
                  properties: { id: { type: string } }
`,
    );
    const server = await startReferenceServer(ir);
    try {
      const rows = await fetch(`${server.url}/items?api_key=${encodeURIComponent(server.token)}`)
        .then((response) => response.json()) as unknown[];
      expect(rows).toHaveLength(3);
    } finally {
      await server.close();
    }
  });

  it("keeps a required non-null nested cursor schema-valid on the last page", async () => {
    const ir = parseOpenApi(
      "required-nested-cursor",
      `openapi: 3.0.3
info: { title: Required Nested Cursor, version: "1" }
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - { in: query, name: cursor, schema: { type: string } }
        - { in: query, name: limit, schema: { type: integer } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [items, pagination]
                properties:
                  items:
                    type: array
                    items:
                      type: object
                      required: [id]
                      properties: { id: { type: string } }
                  pagination:
                    type: object
                    required: [next_cursor]
                    properties:
                      next_cursor: { type: string }
`,
    );
    const server = await startReferenceServer(ir);
    try {
      const page = await fetch(`${server.url}/items?limit=10`).then((response) => response.json()) as {
        pagination: { next_cursor: string };
      };
      expect(page.pagination.next_cursor).toBe("");
    } finally {
      await server.close();
    }
  });

  it("fills required fields the spec names but does not define", () => {
    const value = exampleValue(
      {
        kind: "object",
        name: "Risk",
        properties: {
          risk_level: { kind: "string", enum: ["HIGH"], nullable: false },
        },
        required: ["status", "risk_level"],
        additional: true,
        nullable: false,
      },
      "risk",
      1,
      {},
    );
    expect(value).toEqual(expect.objectContaining({ status: expect.any(String), risk_level: "HIGH" }));
  });

  it("does not confuse distinct nested schemas that share a name", () => {
    const value = exampleValue({
      kind: "object",
      name: "FirewallResponse",
      properties: {
        firewall: {
          kind: "object",
          name: "FirewallResponse",
          properties: {
            id: { kind: "integer", nullable: false },
            rules: { kind: "array", items: { kind: "string", nullable: false }, nullable: false },
          },
          required: ["id", "rules"],
          additional: false,
          nullable: false,
        },
      },
      required: ["firewall"],
      additional: false,
      nullable: false,
    }, "response", 1);
    expect(value).toEqual({ firewall: { id: 1, rules: ["rules_1"] } });
  });

  it("uses the id side of expandable string|object unions", () => {
    const ir = parseOpenApi("expandable", readFileSync(resolve("test/fixtures/expandable.yaml"), "utf8"));
    const customer = ir.schemas.Customer;
    expect(customer).toBeTruthy();
    const value = exampleValue(customer!, "customer", 1, ir.schemas);
    expect(value).toEqual(expect.objectContaining({ id: expect.any(String) }));
    expect(typeof (value as { default_source?: unknown }).default_source).toBe("string");
    const json = JSON.stringify(value);
    expect(json.length).toBeLessThan(400);
    expect(json).not.toMatch(/"customer":\{/);
  });

  it("uses null for nested nullable fields", () => {
    const value = exampleValue(
      {
        kind: "object",
        name: "Invoice",
        properties: {
          error: {
            kind: "union",
            variants: [{ kind: "ref", name: "ApiError" }],
            nullable: true,
          },
        },
        required: ["error"],
        additional: false,
        nullable: false,
      },
      "invoice",
      1,
      {
        ApiError: {
          kind: "object",
          name: "ApiError",
          properties: { message: { kind: "string", nullable: false } },
          required: ["message"],
          additional: false,
          nullable: false,
        },
      },
    );
    expect(value).toEqual({ error: null });
  });

  it("uses a list array before a sibling metadata envelope", async () => {
    const ir = parseOpenApi(
      "records-with-metadata",
      `openapi: 3.0.3
info: { title: Records With Metadata, version: "1" }
paths:
  /audit/records:
    get:
      operationId: listAuditRecords
      responses:
        "200":
          description: records
          content:
            application/json:
              schema:
                type: object
                required: [records]
                properties:
                  records:
                    type: array
                    items:
                      type: object
                      required: [id, action]
                      properties:
                        id: { type: string }
                        action: { type: string }
                  response_metadata:
                    type: object
                    properties:
                      messages:
                        type: array
                        items: { type: string }
`,
    );
    const server = await startReferenceServer(ir);
    try {
      const body = await fetch(`${server.url}/audit/records`).then((response) => response.json()) as {
        records: Array<{ id?: string; action?: string }>;
      };
      expect(body.records[0]).toMatchObject({ id: expect.any(String), action: expect.any(String) });
    } finally {
      await server.close();
    }
  });

  it("does not treat a $id resource object as an envelope", async () => {
    const ir = parseOpenApi(
      "dollar-id",
      `openapi: 3.1.0
info: { title: Dollar Id, version: "1" }
paths:
  /users:
    post:
      operationId: usersCreate
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [email]
              properties:
                email: { type: string }
      responses:
        "201":
          description: user
          content:
            application/json:
              schema:
                type: object
                required: [$id, hashOptions]
                properties:
                  $id: { type: string }
                  hashOptions:
                    oneOf:
                      - type: object
                        required: [type]
                        properties:
                          type: { type: string, enum: [argon2] }
                      - type: "null"
`,
    );
    const server = await startReferenceServer(ir);
    try {
      const response = await fetch(`${server.url}/users`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "user@example.com" }),
      });
      const body = await response.json();
      const op = ir.resources.flatMap((resource) => resource.operations).find((operation) => operation.id === "usersCreate");
      expect(response.status).toBe(201);
      expect(specWireFindings(op!.success, body, ir.schemas)).toEqual([]);
      const shaped = shapeSuccess(op!.success, ir.schemas, {
        overlay: { $id: "user_1", hashOptions: null },
      });
      expect(specWireFindings(op!.success, shaped, ir.schemas)).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("seeds PokeAPI pokemon ids as integers", () => {
    const ir = parseOpenApi("pokeapi-slice", readFileSync(resolve("test/fixtures/pokeapi-slice.yaml"), "utf8"));
    const pokemon = ir.resources.find((row) => row.name === "pokemon");
    expect(pokemon).toBeTruthy();
    const rec = seedRecord(pokemon!, 1, ir.schemas);
    expect(rec.id).toBe(1);
    expect(rec.name).toEqual(expect.any(String));
    expect(rec.url).toEqual(expect.any(String));
  });

  it("lists string items as strings, not seed objects", async () => {
    const ir = parseOpenApi("list-scalars", readFileSync(resolve("test/fixtures/list-scalars.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    try {
      const tokens = (await fetch(`${server.url}/tokens`).then((r) => r.json())) as { ApiTokens: unknown[] };
      expect(tokens.ApiTokens.every((item) => typeof item === "string")).toBe(true);
      const data = await fetch(`${server.url}/data`);
      expect(data.headers.get("content-type")).toContain("application/json");
      expect(typeof await data.json()).toBe("string");
    } finally {
      await server.close();
    }
  });

  it("does not treat 402 as not-found when the spec lists payment required", async () => {
    const ir = parseOpenApi("quote-symbol", readFileSync(resolve("test/fixtures/quote-symbol.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    try {
      const missing = await fetch(`${server.url}/quote/MISSING`);
      expect(missing.status).toBe(404);
      expect(missing.status).not.toBe(402);
    } finally {
      await server.close();
    }
  });

  it("returns 404 for a missing id even when 400 or 401 are listed first", async () => {
    const ir = parseOpenApi("missing-4xx", readFileSync(resolve("test/fixtures/missing-4xx.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    try {
      const user = await fetch(`${server.url}/users/missing`);
      const order = await fetch(`${server.url}/orders/missing`);
      expect(user.status).toBe(404);
      expect(order.status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it("returns 409 and hangs when those probes are armed", async () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    try {
      const headers = { authorization: `Bearer ${server.token}` };
      server.armConflict("get", "/v1/customers/{id}");
      const conflict = await fetch(`${server.url}/v1/customers/customer_1`, { headers });
      expect(conflict.status).toBe(409);
      expect(conflict.headers.get("x-request-id")).toBe("ref-409");
      server.armHang("get", "/v1/customers/{id}");
      const hung = fetch(`${server.url}/v1/customers/customer_1`, { headers });
      const raced = await Promise.race([
        hung.then((row) => row.status),
        new Promise<string>((done) => setTimeout(() => done("still-open"), 80)),
      ]);
      expect(raced).toBe("still-open");
    } finally {
      await server.close();
    }
  });

  it("seeds the get path field so a title lookup hits the store", () => {
    const ir = parseOpenApi("from-list-title", readFileSync(resolve("test/fixtures/from-list-title.yaml"), "utf8"));
    const pages = ir.resources.find((row) => row.name === "pages");
    expect(pages).toBeTruthy();
    const rec = seedRecord(pages!, 1, ir.schemas);
    expect(rec.id).toBe("page_1");
    expect(rec.title).toBe("page_1");
  });

});

// britbox class: a required array sits below the example depth cap.
const DEEP_SPEC = (() => {
  let schema: Record<string, unknown> = {
    type: "object",
    required: ["scopes"],
    properties: { scopes: { type: "array", items: { type: "string" } } },
  };
  for (let i = 0; i < 12; i += 1) schema = { type: "object", required: ["child"], properties: { child: schema } };
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Deep", version: "1" },
    paths: { "/deep": { get: { operationId: "getDeep", responses: { "200": { description: "ok", content: { "application/json": { schema } } } } } } },
  });
})();

// bbc class: a $ref cycle whose required fields are themselves an array and an object.
const CYCLE_SPEC = `openapi: 3.0.3
info: { title: Cycle, version: "1" }
paths:
  /nodes:
    get:
      operationId: getNode
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Node" }
components:
  schemas:
    Node:
      type: object
      required: [label, children, meta]
      properties:
        label: { type: string }
        children: { type: array, items: { $ref: "#/components/schemas/Node" } }
        meta: { $ref: "#/components/schemas/Meta" }
    Meta:
      type: object
      required: [tags]
      properties:
        tags: { type: array, items: { type: string } }
`;

describe("a guarded example still satisfies required", () => {
  it("carries required objects and arrays past the depth cap and around a cycle", () => {
    for (const source of [DEEP_SPEC, CYCLE_SPEC]) {
      const ir = parseOpenApi("guard", source);
      const op = ir.resources.flatMap((r) => r.operations)[0]!;
      const value = shapeSuccess(op.success, ir.schemas, { index: 1 });
      expect(specWireFindings(op.success, value, ir.schemas)).toEqual([]);
    }
  });
});

// bbc class: the declared cursor is a link object, not a bare token.
const OBJECT_CURSOR_SPEC = `openapi: 3.0.3
info: { title: Feeds, version: "1" }
paths:
  /feeds:
    get:
      operationId: listFeeds
      parameters:
        - { name: page, in: query, schema: { type: integer } }
        - { name: page_size, in: query, schema: { type: integer } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  results:
                    type: array
                    items: { type: object, properties: { id: { type: string } } }
                  pagination:
                    type: object
                    properties:
                      next:
                        type: object
                        required: [href]
                        properties: { href: { type: string } }
`;

describe("a served cursor honours its declared type", () => {
  it("builds the declared object shape instead of writing the bare token", async () => {
    const ir = parseOpenApi("feeds", OBJECT_CURSOR_SPEC);
    const op = ir.resources.flatMap((r) => r.operations).find((item) => item.id === "listFeeds")!;
    const server = await startReferenceServer(ir);
    try {
      const page = await fetch(`${server.url}/feeds?page=1&page_size=2`).then((r) => r.json());
      expect(specWireFindings(op.success, page, ir.schemas)).toEqual([]);
      const next = (page as { pagination: { next: unknown } }).pagination.next;
      expect(typeof (next as { href: unknown }).href).toBe("string");
    } finally {
      await server.close();
    }
  });
});

describe("a Polar-shaped update", () => {
  const ir = () => parseOpenApi("shop", readFileSync(resolve("test/fixtures/polar-product-update.yaml"), "utf8"));

  it("answers with the merged body, not the seed", async () => {
    const api = ir();
    const server = await startReferenceServer(api);
    const headers = { authorization: `Bearer ${server.token}`, "content-type": "application/json" };
    try {
      const [id] = await seededIds(server, "/v1/products");
      const patched = await fetch(`${server.url}/v1/products/${id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ name: "Renamed" }),
      });
      expect(patched.status).toBe(200);
      expect(await patched.json()).toMatchObject({ id, name: "Renamed" });
      const got = await fetch(`${server.url}/v1/products/${id}`, { headers }).then((r) => r.json());
      expect(got).toMatchObject({ name: "Renamed" });
    } finally {
      await server.close();
    }
  });

  it("stubs a const-typed nested field with the value the spec declares", async () => {
    const api = ir();
    const server = await startReferenceServer(api);
    const list = api.resources.flatMap((r) => r.operations).find((op) => op.id === "listProducts")!;
    try {
      const page = await fetch(`${server.url}/v1/products/`, {
        headers: { authorization: `Bearer ${server.token}` },
      }).then((r) => r.json()) as { items: { medias: { service: string }[] }[] };
      expect(page.items[0]!.medias[0]!.service).toBe("product_media");
      expect(specWireFindings(list.success, page, api.schemas)).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
