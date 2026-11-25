// The reference server is the stand-in on the kernel recording server (src/serve.ts). Real sockets;
// the client is fetch. What the stand-in itself answers is in test/targets-standin.test.ts; this
// file pins what the shim adds and keeps: the handle, the token, the armed answers, reset, observe.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { parseGraphql } from "../src/graphql.js";
import type { OperationKey } from "../src/match/key.js";
import { contractOfApi, REFERENCE_TOKEN, startReferenceServer, type ServedRequest, type ServeHandle } from "../src/serve.js";
import { parseOpenApi, startReferenceServer as startCompat } from "./helpers/compat.js";

const harbor = parseOpenApi("examples/harbor/openapi.yaml", readFileSync("examples/harbor/openapi.yaml", "utf8"));
const depot = parseOpenApi("test/fixtures/standin/depot.yaml", readFileSync("test/fixtures/standin/depot.yaml", "utf8"));
const auth = { authorization: `Bearer ${REFERENCE_TOKEN}` };

let server: ServeHandle | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function json(url: string, init?: RequestInit): Promise<{ status: number; body: unknown; headers: Headers }> {
  const response = await fetch(url, init);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined, headers: response.headers };
}

describe("reference server on the stand-in", () => {
  it("serves Harbor: seeded rows, a get by an id the list returned, a create the next list shows", async () => {
    server = await startReferenceServer(harbor);
    expect(server.token).toBe(REFERENCE_TOKEN);
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const list = await json(`${server.url}/v1/customers`, { headers: auth });
    expect(list.status).toBe(200);
    const rows = list.body as Array<{ id: string }>;
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);
    const got = await json(`${server.url}/v1/customers/${rows[1]!.id}`, { headers: auth });
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ id: rows[1]!.id });
    const created = await json(`${server.url}/v1/customers`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ email: "grace@example.com", name: "Grace" }) });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ email: "grace@example.com", name: "Grace" });
    const after = await json(`${server.url}/v1/customers`, { headers: auth });
    expect((after.body as Array<{ id: string }>).map((row) => row.id)).toContain((created.body as { id: string }).id);
  });

  it("compares the token: none is 401, a wrong one is 401, the handle's own is accepted, an open operation needs none", async () => {
    server = await startReferenceServer(harbor, 0, { token: "tok_custom" });
    expect(server.token).toBe("tok_custom");
    expect((await json(`${server.url}/v1/customers`)).status).toBe(401);
    expect((await json(`${server.url}/v1/customers`, { headers: auth })).status).toBe(401);
    expect((await json(`${server.url}/v1/customers`, { headers: { authorization: "Bearer tok_custom" } })).status).toBe(200);
    expect((await json(`${server.url}/v1/health`)).status).toBe(200);
  });

  it("answers a request that breaks the spec with a 4xx the operation declares, and stores nothing", async () => {
    server = await startReferenceServer(depot);
    const before = await json(`${server.url}/widgets`, { headers: auth });
    const broken = await json(`${server.url}/widgets`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ name: 7 }) });
    expect(broken.status).toBe(422);
    expect(contractOfApi(depot).operation("POST /widgets" as OperationKey)!.responses.map((response) => response.status)).toContain(422);
    const after = await json(`${server.url}/widgets`, { headers: auth });
    expect(after.body).toEqual(before.body);
    expect((await json(`${server.url}/nowhere`, { headers: auth })).status).toBe(404);
  });

  it("arms one 429 with retry-after 0, one 409 and one request with no answer, each for the next request to that operation only", async () => {
    server = await startReferenceServer(harbor);
    const id = ((await json(`${server.url}/v1/customers`, { headers: auth })).body as Array<{ id: string }>)[0]!.id;
    server.armRateLimit("get", "/v1/customers/{id}");
    expect((await json(`${server.url}/v1/customers`, { headers: auth })).status).toBe(200);
    const limited = await json(`${server.url}/v1/customers/${id}`, { headers: auth });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("0");
    expect(limited.body).toEqual({ error: "rate_limited" });
    expect((await json(`${server.url}/v1/customers/${id}`, { headers: auth })).status).toBe(200);
    server.armConflict("GET", "/v1/customers/{id}");
    expect((await json(`${server.url}/v1/customers/${id}`, { headers: auth })).status).toBe(409);
    expect((await json(`${server.url}/v1/customers/${id}`, { headers: auth })).status).toBe(200);
    server.armHang("get", "/v1/customers/{id}");
    await expect(fetch(`${server.url}/v1/customers/${id}`, { headers: auth, signal: AbortSignal.timeout(300) })).rejects.toThrow();
    expect((await json(`${server.url}/v1/customers/${id}`, { headers: auth })).status).toBe(200);
  });

  it("an armed answer still needs the token", async () => {
    server = await startReferenceServer(harbor);
    server.armRateLimit("get", "/v1/customers");
    expect((await json(`${server.url}/v1/customers`)).status).toBe(401);
    expect((await json(`${server.url}/v1/customers`, { headers: auth })).status).toBe(429);
  });

  it("reset goes back to the seeded rows and disarms", async () => {
    server = await startReferenceServer(harbor);
    const seeded = await json(`${server.url}/v1/customers`, { headers: auth });
    await json(`${server.url}/v1/customers`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ email: "grace@example.com", name: "Grace" }) });
    server.armConflict("get", "/v1/customers");
        server.reset();
    const again = await json(`${server.url}/v1/customers`, { headers: auth });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(seeded.body);
  });

  it("observe sees every request before it is answered, with its query, headers and body", async () => {
    const seen: ServedRequest[] = [];
    server = await startReferenceServer(harbor, 0, { observe: (request) => seen.push(request) });
    await json(`${server.url}/v1/customers?limit=2`);
    await json(`${server.url}/v1/customers`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: '{"email":"a@example.com","name":"A"}' });
    expect(seen.map((request) => `${request.method} ${request.path}`)).toEqual(["GET /v1/customers", "POST /v1/customers"]);
    expect(seen[0]!.query.get("limit")).toBe("2");
    expect(seen[1]!.headers.authorization).toBe(auth.authorization);
    expect(seen[1]!.body.toString("utf8")).toBe('{"email":"a@example.com","name":"A"}');
  });

  it("listens on the port it is given", async () => {
    const first = await startReferenceServer(harbor);
    const port = Number(new URL(first.url).port);
    await first.close();
    server = await startReferenceServer(harbor, port);
    expect(server.url).toBe(`http://127.0.0.1:${port}`);
  });

  it("has no stand-in for an API with no OpenAPI document behind it, and says so", async () => {
    const sdl = parseGraphql("linear.graphql", "type Query { ping: String }");
    await expect(startReferenceServer(sdl)).rejects.toThrow(/no OpenAPI or Swagger 2 document behind this API/);
    expect(() => contractOfApi(JSON.parse(JSON.stringify(harbor)))).toThrow(/no OpenAPI or Swagger 2 document/);
  });

  it("builds one contract per API view", () => {
    expect(contractOfApi(harbor)).toBe(contractOfApi(harbor));
    expect(contractOfApi(harbor).keys()).toContain("GET /v1/customers/{id}");
  });

  it("the compat entry point starts the same server", async () => {
    server = await startCompat(harbor);
    expect(server.token).toBe(REFERENCE_TOKEN);
    expect((await json(`${server.url}/v1/customers`, { headers: auth })).status).toBe(200);
  });
});
