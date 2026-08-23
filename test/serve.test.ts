import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { exampleValue, seedRecord, startReferenceServer } from "../src/serve.js";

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
      expect(page1.pagination.max_page).toBe(2);
      expect("next_cursor" in page1).toBe(false);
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
