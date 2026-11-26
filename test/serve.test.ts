import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { OperationKind } from "../src/ir.js";
import { parseOpenApi } from "./helpers/compat.js";
import { resolveSchema } from "../src/schema.js";
import { exampleValue, seedRecord, shapeSuccess, startReferenceServer } from "../src/serve.js";
import { specWireFindings } from "../src/spec-wire.js";

const SERVER_KINDS: Record<OperationKind, true> = {
  list: true,
  get: true,
  create: true,
  update: true,
  delete: true,
  action: true,
};

describe("reference server", () => {
  it("serves Harbor list, create, get, and 401 without a token", async () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    try {
      const denied = await fetch(`${server.url}/v1/customers`);
      expect(denied.status).toBe(401);
      const headers = { authorization: `Bearer ${server.token}` };
      const list = await fetch(`${server.url}/v1/customers`, { headers }).then((r) => r.json()) as { id: string }[];
      expect(list.length).toBeGreaterThanOrEqual(5);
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
        body: JSON.stringify({ customer_id: "customer_1", status: "not-a-status" }),
      });
      expect(badStatus.status).toBe(422);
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
      expect(rows).toHaveLength(5);
    } finally {
      await server.close();
    }
  });

  it("pages Polar-style items without inventing next_cursor", async () => {
    const ir = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    const server = await startReferenceServer(ir);
    try {
      const headers = { authorization: `Bearer ${server.token}` };
      const page1 = await fetch(`${server.url}/v1/customers/?page=1&limit=2`, { headers }).then((r) => r.json()) as {
        items: unknown[];
        pagination: { max_page: number };
      };
      expect(page1.items).toHaveLength(2);
      // Five seeded customers at limit 2: max_page is the real last page, the one a page-number pager stops on.
      expect(page1.pagination.max_page).toBe(3);
      expect("next_cursor" in page1).toBe(false);
      const page3 = await fetch(`${server.url}/v1/customers/?page=3&limit=2`, { headers }).then((r) => r.json()) as { items: unknown[] };
      expect(page3.items).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it("writes cursor pagination into a nested pagination object", async () => {
    const ir = parseOpenApi(
      "nested-cursor",
      `openapi: 3.0.3
info: { title: Nested Cursor, version: "1" }
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - { in: query, name: limit, schema: { type: integer } }
        - { in: query, name: cursor, schema: { type: string } }
      responses:
        "200":
          description: items
          content:
            application/json:
              schema:
                type: object
                required: [data, pagination]
                properties:
                  data:
                    type: array
                    items:
                      type: object
                      required: [id]
                      properties: { id: { type: string } }
                  pagination:
                    type: object
                    required: [next_cursor]
                    properties:
                      next_cursor: { type: [string, "null"] }
`,
    );
    const server = await startReferenceServer(ir);
    try {
      const page = await fetch(`${server.url}/items?limit=2`).then((response) => response.json()) as {
        pagination: { next_cursor: string | null };
      };
      expect(page.pagination.next_cursor).toBe("2");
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

  it("uses the child path parameter when a parent parameter is named id", async () => {
    const ir = parseOpenApi(
      "nested-parent-id",
      `openapi: 3.0.3
info: { title: Nested Parent Id, version: "1" }
paths:
  /accounts/{id}/agents/{agent_id}:
    get:
      operationId: getAgent
      parameters:
        - { in: path, name: id, required: true, schema: { type: string } }
        - { in: path, name: agent_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: found
          content:
            application/json:
              schema:
                type: object
                required: [id, agent_id]
                properties:
                  id: { type: string }
                  agent_id: { type: string }
        "404": { description: missing }
`,
    );
    const server = await startReferenceServer(ir);
    try {
      const response = await fetch(`${server.url}/accounts/account_1/agents/agent_1`);
      expect(response.status).toBe(200);
    } finally {
      await server.close();
    }
  });

  it("keeps stored ids when paginating discriminated-union items", async () => {
    const ir = parseOpenApi(
      "pagination-union",
      readFileSync(resolve("test/fixtures/pagination-union.yaml"), "utf8"),
    );
    const server = await startReferenceServer(ir);
    try {
      const page1 = await fetch(`${server.url}/animals?page=1&limit=2`).then((row) => row.json()) as {
        items: Array<{ id: string; kind: string }>;
      };
      const page2 = await fetch(`${server.url}/animals?page=2&limit=2`).then((row) => row.json()) as {
        items: Array<{ id: string; kind: string }>;
      };
      expect(page1.items.map((item) => item.id)).toEqual(["animal_1", "animal_2"]);
      expect(page2.items.map((item) => item.id)).toEqual(["animal_3", "animal_4"]);
      expect(new Set([...page1.items, ...page2.items].map((item) => item.id))).toHaveLength(4);
      expect(
        [...page1.items, ...page2.items].every((item) => item.kind === "cat" || item.kind === "dog"),
      ).toBe(true);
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

  it("shapes every operation kind against the declared success schema", async () => {
    const ir = parseOpenApi("kind-guard", readFileSync(resolve("test/fixtures/kind-guard.yaml"), "utf8"));
    const ops = ir.resources.flatMap((resource) => resource.operations.map((op) => ({ resource, op })));
    const seen = new Set(ops.map((row) => row.op.kind));
    expect([...seen].sort()).toEqual(Object.keys(SERVER_KINDS).sort());

    const server = await startReferenceServer(ir);
    try {
      const seed = seedRecord(ops.find((row) => row.op.kind === "get")!.resource, 1, ir.schemas);
      const id = String(seed.id);
      const order: OperationKind[] = ["list", "get", "create", "update", "action", "delete"];
      for (const kind of order) {
        const row = ops.find(
          (item) => item.op.kind === kind && resolveSchema(item.op.success, ir.schemas).kind !== "any",
        );
        expect(row, `missing usable ${kind}`).toBeTruthy();
        const { op } = row!;
        const path = op.path.replace(/\{[^}]+\}/g, encodeURIComponent(id));
        const method = op.method.toUpperCase();
        const init: RequestInit = { method };
        if (method !== "GET" && method !== "DELETE") {
          init.headers = { "content-type": "application/json" };
          init.body = JSON.stringify(
            kind === "create" || kind === "update" ? { name: "kind-guard" } : { reason: "echo-must-drop" },
          );
        }
        const res = await fetch(`${server.url}${path}`, init);
        expect(res.status, `${kind} ${method} ${path}`).toBe(op.successStatus || (kind === "create" ? 201 : 200));
        if (res.status === 204) {
          expect(await res.text()).toBe("");
          continue;
        }
        const body = await res.json();
        expect(specWireFindings(op.success, body, ir.schemas), `${kind} ${op.id}`).toEqual([]);
        if (kind === "action" && body && typeof body === "object" && !Array.isArray(body)) {
          expect(body).not.toHaveProperty("reason");
          expect(body).not.toHaveProperty("ok");
        }
      }

      const ready = await fetch(`${server.url}/readyz`).then((row) => row.json());
      expect(ready).toEqual({ ok: true });
    } finally {
      await server.close();
    }
  });
});

// archive.org and Adyen class: a page whose previous cursor is a plain string.
// Serving null there is a lie the generated client refuses to parse.
const PREVIOUS_SPEC = `openapi: 3.0.0
info: { title: Prev, version: "1" }
paths:
  /strict:
    get:
      operationId: listStrict
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [results, previous]
                properties:
                  results: { type: array, items: { type: object, properties: { id: { type: string } } } }
                  next: { type: string, nullable: true }
                  previous: { type: string }
  /loose:
    get:
      operationId: listLoose
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [results]
                properties:
                  results: { type: array, items: { type: object, properties: { id: { type: string } } } }
                  previous: { type: string, nullable: true }
`;

describe("a served page honours the declared previous cursor", () => {
  it("serves null only where the schema allows it", async () => {
    const ir = parseOpenApi("prev", PREVIOUS_SPEC);
    const server = await startReferenceServer(ir);
    try {
      const strictOp = ir.resources.flatMap((r) => r.operations).find((op) => op.id === "listStrict")!;
      const strict = await fetch(`${server.url}/strict`).then((r) => r.json());
      expect(specWireFindings(strictOp.success, strict, ir.schemas)).toEqual([]);
      expect(typeof (strict as { previous: unknown }).previous).toBe("string");

      const loose = await fetch(`${server.url}/loose`).then((r) => r.json());
      expect((loose as { previous: unknown }).previous).toBeNull();
    } finally {
      await server.close();
    }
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

// airbyte class: required names json_schema beside a property called jsonSchema,
// on an object that also forbids extra keys.
const CONTRADICTORY_REQUIRED_SPEC = `openapi: 3.0.3
info: { title: Streams, version: "1" }
paths:
  /streams:
    get:
      operationId: getStream
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                additionalProperties: false
                required: [name, json_schema]
                properties:
                  name: { type: string }
                  jsonSchema: { type: object, additionalProperties: true }
  /open:
    get:
      operationId: getOpen
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [json_schema]
                properties: { name: { type: string } }
`;

describe("an unsatisfiable required name", () => {
  it("is dropped where the schema forbids extra keys and kept where it does not", async () => {
    const ir = parseOpenApi("streams", CONTRADICTORY_REQUIRED_SPEC);
    const ops = ir.resources.flatMap((r) => r.operations);
    const closed = ops.find((op) => op.id === "getStream")!;
    const open = ops.find((op) => op.id === "getOpen")!;
    expect(resolveSchema(closed.success, ir.schemas)).toMatchObject({ required: ["name"] });
    expect(resolveSchema(open.success, ir.schemas)).toMatchObject({ required: ["json_schema"] });
    const server = await startReferenceServer(ir);
    try {
      for (const op of [closed, open]) {
        const path = op.path;
        const body = await fetch(`${server.url}${path}`).then((r) => r.json());
        expect(specWireFindings(op.success, body, ir.schemas), op.id).toEqual([]);
      }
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
      const patched = await fetch(`${server.url}/v1/products/product_1`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ name: "Renamed" }),
      });
      expect(patched.status).toBe(200);
      expect(await patched.json()).toMatchObject({ id: "product_1", name: "Renamed" });
      const got = await fetch(`${server.url}/v1/products/product_1`, { headers }).then((r) => r.json());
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

// A param-free GET whose success schema carries its own identity is one record, not a
// page. `itemSchema` and `listItemsPath` have to agree on that: while only the first
// knew it, the seeded record shaped a correct `entitlements[0]` and the served body
// carried whole accounts in the same field.
const SINGLETON_SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "S", version: "1.0.0" },
  servers: [{ url: "https://s.example" }],
  paths: {
    "/account": {
      get: {
        operationId: "getAccount",
        responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Account" } } } } },
      },
    },
  },
  components: {
    schemas: {
      Account: {
        type: "object",
        required: ["id", "entitlements"],
        properties: {
          id: { type: "string" },
          entitlements: { type: "array", items: { $ref: "#/components/schemas/Entitlement" } },
        },
      },
      Entitlement: {
        type: "object",
        required: ["deliveryType"],
        properties: { deliveryType: { type: "string", enum: ["Download", "Stream"] } },
      },
    },
  },
});

describe("a singleton read", () => {
  it("shapes an array field the same way in the seeded record and on the wire", async () => {
    const ir = parseOpenApi("s", SINGLETON_SPEC);
    const resource = ir.resources[0]!;
    const op = resource.operations.find((item) => item.id === "getAccount")!;
    const seeded = seedRecord(resource, 1, ir.schemas);
    const server = await startReferenceServer(ir);
    try {
      const body = await fetch(`${server.url}/account`, {
        headers: { authorization: `Bearer ${server.token}` },
      }).then((r) => r.json()) as { entitlements: unknown[] };
      expect(body.entitlements).toEqual(seeded.entitlements);
      // An entitlement, not the account that holds it.
      expect(Object.keys(body.entitlements[0] as object)).toEqual(["deliveryType"]);
      expect(specWireFindings(op.success, body, ir.schemas)).toEqual([]);
    } finally {
      await server.close();
    }
  });
});

// A PATCH body merges into the stored record before shaping. A shallow spread
// replaced the record's nested object with the body's partial one, and the
// index-1 stub value answered and persisted in the dropped sibling's place.
const NESTED_PATCH_SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "N", version: "1.0.0" },
  servers: [{ url: "https://n.example" }],
  paths: {
    "/widgets": {
      post: {
        operationId: "createWidget",
        requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/WidgetInput" } } } },
        responses: { "201": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Widget" } } } } },
      },
    },
    "/widgets/{id}": {
      get: {
        operationId: "getWidget",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Widget" } } } } },
      },
      patch: {
        operationId: "updateWidget",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/WidgetInput" } } } },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Widget" } } } } },
      },
    },
  },
  components: {
    schemas: {
      Widget: {
        type: "object",
        required: ["id", "name", "settings"],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          settings: { $ref: "#/components/schemas/Settings" },
        },
      },
      WidgetInput: {
        type: "object",
        properties: { name: { type: "string" }, settings: { $ref: "#/components/schemas/Settings" } },
      },
      Settings: {
        type: "object",
        required: ["theme", "lang"],
        properties: { theme: { type: "string" }, lang: { type: "string" } },
      },
    },
  },
});

describe("a nested PATCH", () => {
  it("keeps the record's nested siblings on the wire and on the next read", async () => {
    const ir = parseOpenApi("n", NESTED_PATCH_SPEC);
    const server = await startReferenceServer(ir);
    const headers = { authorization: `Bearer ${server.token}`, "content-type": "application/json" };
    try {
      const created = await fetch(`${server.url}/widgets`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "W", settings: { theme: "light", lang: "en" } }),
      }).then((r) => r.json()) as { id: string };
      const patched = await fetch(`${server.url}/widgets/${created.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ settings: { theme: "dark" } }),
      }).then((r) => r.json()) as { settings: { theme: string; lang: string } };
      expect(patched.settings).toEqual({ theme: "dark", lang: "en" });
      const got = await fetch(`${server.url}/widgets/${created.id}`, { headers }).then((r) => r.json()) as {
        name: string;
        settings: { theme: string; lang: string };
      };
      expect(got.settings).toEqual({ theme: "dark", lang: "en" });
      expect(got.name).toBe("W");
    } finally {
      await server.close();
    }
  });
});
