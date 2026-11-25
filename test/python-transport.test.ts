import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { parseGraphql } from "../src/graphql.js";
import { spawnPython } from "../src/python-floor.js";
import { writeGenerated } from "../src/write.js";

function runPython(dir: string, source: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const path = join(dir, "probe.py");
  writeFileSync(path, `import json, sys\nsys.path.insert(0, ${JSON.stringify(dir)})\n${source}\n`);
  return new Promise((done, fail) => {
    const child = spawnPython([path], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error("python transport probe timed out"));
    }, 20_000);
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", (error) => { clearTimeout(timer); fail(error); });
    child.on("close", (code) => { clearTimeout(timer); done({ code, stdout, stderr }); });
  });
}

async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected TCP address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

function writeKit(name: string, source: string): { dir: string; className: string } {
  const ir = parseOpenApi(name, source);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-python-transport-"));
  writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
  return { dir, className: clientClassName(ir) };
}

describe("generated Python transport", () => {
  it("validates array response items into the declared Pydantic model in sync and async clients", async () => {
    const source = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Inventory", version: "1" },
      paths: {
        "/widgets": {
          get: {
            operationId: "listWidgets",
            tags: ["widgets"],
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["id", "count"],
                        properties: { id: { type: "string" }, count: { type: "integer" } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const { dir, className } = writeKit("inventory.json", source);
    const generated = readFileSync(join(dir, "sdk.py"), "utf8");
    // Inside a class with a method named list, the annotation spells typing.List.
    expect(generated).toMatch(/def list\([^)]*\) -> [^:]*List\[[A-Za-z]+ResponseModel\][^:]*:/);
    expect(generated).toMatch(/def listWidgets\([^)]*\) -> ApiResponse\[list\[/);
    const server = await listen((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify([{ id: "w1", count: 7 }]));
    });
    try {
      const result = await runPython(dir, `
import asyncio
import sdk

client = sdk.${className}(${JSON.stringify(server.url)}, validate=True)
sync_items = client.widgets.list()
raw = client.with_raw_response.widgets.list()

async def run_async():
    async with sdk.Async${className}(${JSON.stringify(server.url)}, validate=True) as client:
        values = await client.widgets.list()
        return {"type": type(values[0]).__name__, "count": values[0].count}

strict = sdk.${className}(${JSON.stringify(server.url)}, strict_response_validation=True)
try:
    strict.widgets.list()
    strict_error = None
except Exception as error:
    strict_error = type(error).__name__

print(json.dumps({
    "sync": {"type": type(sync_items[0]).__name__, "count": sync_items[0].count},
    "raw": {"type": type(raw.data[0]).__name__, "count": raw.data[0].count},
    "async": asyncio.run(run_async()),
    "strict_error": strict_error,
}))
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        sync: { type: "WidgetsListResponseModel", count: 7 },
        raw: { type: "WidgetsListResponseModel", count: 7 },
        async: { type: "WidgetsListResponseModel", count: 7 },
        strict_error: null,
      });
    } finally {
      await server.close();
    }
  }, 30_000);

  it("keeps injected sync and async clients caller-owned and returns call-scoped raw responses", async () => {
    const harbor = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
    const { dir, className } = writeKit("harbor", harbor);
    const server = await listen((_request, response) => {
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "req-1" });
      response.end(JSON.stringify({ id: "c1", email: "a@example.test", name: "A", created_at: "now", phone: null }));
    });
    try {
      const result = await runPython(dir, `
import asyncio, httpx
import sdk

class TrackingClient(httpx.Client):
    def __init__(self):
        super().__init__()
        self.close_calls = 0
    def close(self):
        self.close_calls += 1
        super().close()

class TrackingAsyncClient(httpx.AsyncClient):
    def __init__(self):
        super().__init__()
        self.close_calls = 0
    async def aclose(self):
        self.close_calls += 1
        await super().aclose()

sync_transport = TrackingClient()
client = sdk.${className}(${JSON.stringify(server.url)}, "token", http_client=sync_transport)
raw = client.with_raw_response.customers.get("c1")
client.close()
client.close()

async def run_async():
    transport = TrackingAsyncClient()
    client = sdk.Async${className}(${JSON.stringify(server.url)}, "token", http_client=transport)
    raw = await client.with_raw_response.customers.get("c1")
    await client.aclose()
    await client.aclose()
    result = {"status": raw.response.status_code, "request_id": raw.request_id, "id": raw.data["id"], "close_calls": transport.close_calls}
    await transport.aclose()
    return result

async_result = asyncio.run(run_async())
print(json.dumps({
    "sync": {"status": raw.response.status_code, "request_id": raw.request_id, "id": raw.data["id"], "close_calls": sync_transport.close_calls},
    "async": async_result,
}))
sync_transport.close()
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        sync: { status: 200, request_id: "req-1", id: "c1", close_calls: 0 },
        async: { status: 200, request_id: "req-1", id: "c1", close_calls: 0 },
      });
    } finally {
      await server.close();
    }
  }, 30_000);

  it("resolves OpenAPI auth alternatives per attempt and fails missing auth before network", async () => {
    const fixture = readFileSync(resolve("test/fixtures/auth-authority.openapi.json"), "utf8");
    const { dir, className } = writeKit("auth-authority.openapi.json", fixture);
    const seen: Array<{ url: string; authorization?: string; key?: string; cookie?: string }> = [];
    let inherited = 0;
    const server = await listen((request, response) => {
      seen.push({
        url: request.url ?? "",
        authorization: request.headers.authorization,
        key: request.headers["x-api-key"] as string | undefined,
        cookie: request.headers.cookie,
      });
      inherited += request.url?.startsWith("/inherited") ? 1 : 0;
      const status = request.url?.startsWith("/inherited") && inherited % 2 === 1 ? 500 : 200;
      response.writeHead(status, { "content-type": "application/json", "retry-after": "0" });
      response.end(JSON.stringify({ ok: status === 200 }));
    });
    try {
      const result = await runPython(dir, `
import asyncio
import sdk

missing = sdk.${className}(${JSON.stringify(server.url)})
try:
    missing.raw.getInherited()
    raise SystemExit("expected missing auth")
except sdk.AuthProviderError as error:
    missing_type = error.type

def bad_provider():
    raise RuntimeError("provider exploded")
bad = sdk.${className}(${JSON.stringify(server.url)}, auth=bad_provider)
try:
    bad.raw.getInherited()
    raise SystemExit("expected provider error")
except sdk.AuthProviderError as error:
    provider_cause = type(error.__cause__).__name__

sync_tokens = []
def sync_provider():
    token = "sync-" + str(len(sync_tokens) + 1)
    sync_tokens.append(token)
    return sdk.BearerAuth(token)

sync = sdk.${className}(${JSON.stringify(server.url)}, auth=sync_provider, max_retries=1, sleep=lambda _delay: None)
sync.raw.getInherited()
query = sdk.${className}(${JSON.stringify(server.url)}, auth={"QueryKey": sdk.ApiKeyAuth("query-secret")})
query.raw.getQuery()
and_auth = sdk.${className}(${JSON.stringify(server.url)}, auth={"CookieKey": sdk.ApiKeyAuth("cookie-secret"), "HeaderKey": sdk.ApiKeyAuth("header-secret")})
and_auth.raw.getInherited(max_retries=1)

async_tokens = []
async def async_provider():
    token = "async-" + str(len(async_tokens) + 1)
    async_tokens.append(token)
    return sdk.BearerAuth(token)

async def run_async():
    async with sdk.Async${className}(${JSON.stringify(server.url)}, auth=async_provider, max_retries=1, sleep=lambda _delay: None) as client:
        await client.raw.getInherited()

asyncio.run(run_async())

optional_anon = sdk.${className}(${JSON.stringify(server.url)})
optional_anon.raw.getOptional()
optional_token = sdk.${className}(${JSON.stringify(server.url)}, token="user:pw")
optional_token.raw.getOptional()
token_query = sdk.${className}(${JSON.stringify(server.url)}, token="legacy-key")
token_query.raw.getQuery()

async def run_async_optional():
    async with sdk.Async${className}(${JSON.stringify(server.url)}) as anon:
        await anon.raw.getOptional()

asyncio.run(run_async_optional())
origin_checks = {
    "default_port": sdk._origin("http://API.example.com:80/a") == sdk._origin("http://api.example.com/b"),
    "scheme_split": sdk._origin("https://api.example.com/a") != sdk._origin("http://api.example.com/a"),
    "host_split": sdk._origin("http://api.example.com/a") != sdk._origin("http://evil.example.com/a"),
}
print(json.dumps({"missing": missing_type, "provider_cause": provider_cause, "sync_tokens": sync_tokens, "async_tokens": async_tokens, "origin": origin_checks}))
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        missing: "auth_provider_error",
        provider_cause: "RuntimeError",
        sync_tokens: ["sync-1", "sync-2"],
        async_tokens: ["async-1", "async-2"],
        origin: { default_port: true, scheme_split: true, host_split: true },
      });
      const optional = seen.filter((entry) => entry.url.startsWith("/optional"));
      expect(optional.map((entry) => entry.authorization)).toEqual([
        undefined,
        `Basic ${Buffer.from("user:pw").toString("base64")}`,
        undefined,
      ]);
      expect(seen.some((entry) => entry.url.includes("api_key=legacy-key"))).toBe(true);
      expect(seen.map((entry) => entry.authorization).filter(Boolean)).toContain("Bearer sync-1");
      expect(seen.map((entry) => entry.authorization).filter(Boolean)).toContain("Bearer sync-2");
      expect(seen.some((entry) => entry.url.includes("api_key=query-secret"))).toBe(true);
      expect(seen.some((entry) => entry.key === "header-secret" && entry.cookie === "session=cookie-secret")).toBe(true);
      expect(seen.map((entry) => entry.authorization).filter(Boolean)).toContain("Bearer async-1");
      expect(seen.map((entry) => entry.authorization).filter(Boolean)).toContain("Bearer async-2");
    } finally {
      await server.close();
    }
  }, 30_000);

  it("follows only same-origin redirects, accepts explicit auth, exports 422, rotates owned async clients, and preserves task cancellation", async () => {
    const document = JSON.parse(readFileSync(resolve("test/fixtures/auth-authority.openapi.json"), "utf8")) as {
      paths: Record<string, unknown>;
    };
    document.paths["/unprocessable"] = {
      get: {
        operationId: "getUnprocessable",
        security: [],
        responses: { "200": { description: "ok" }, "422": { description: "invalid" } },
      },
    };
    const { dir, className } = writeKit("auth-redirect.json", JSON.stringify(document));
    let foreignHits = 0;
    const foreign = await listen((_request, response) => {
      foreignHits += 1;
      response.end("unexpected");
    });
    let hits = 0;
    const origin = await listen((request, response) => {
      hits += 1;
      const path = new URL(request.url ?? "/", "http://local").pathname;
      if (path === "/inherited") {
        response.writeHead(302, { location: "/final" });
        response.end();
      } else if (path === "/query") {
        response.writeHead(302, { location: `${foreign.url}/capture` });
        response.end();
      } else if (path === "/unprocessable") {
        response.writeHead(422, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "invalid" }));
      } else {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      }
    });
    try {
      const result = await runPython(dir, `
import asyncio
import sdk

sync = sdk.${className}(${JSON.stringify(origin.url)}, headers={"Authorization": "Explicit sync"})
sync_value = sync.raw.getInherited()
sync.close()

query = sdk.${className}(${JSON.stringify(origin.url)}, auth={"QueryKey": sdk.ApiKeyAuth("query-secret")}, max_retries=0)
try:
    query.raw.getQuery()
    cross_origin = None
except sdk.ApiConnectionError as error:
    cross_origin = error.type
query.close()

plain = sdk.${className}(${JSON.stringify(origin.url)})
try:
    plain.raw.getUnprocessable()
    status_error = None
except sdk.UnprocessableEntityError as error:
    status_error = {"status": error.status, "type": error.type}
plain.close()

async def same_origin():
    client = sdk.Async${className}(${JSON.stringify(origin.url)}, headers={"Authorization": "Explicit async"})
    value = await client.raw.getInherited()
    await client.aclose()
    return value

rotating = sdk.Async${className}(${JSON.stringify(origin.url)})
async def first_loop():
    await rotating.raw.getPublic()
    return rotating._http
old = asyncio.run(first_loop())
async def second_loop():
    await rotating.raw.getPublic()
    current = rotating._http
    old_closed = old.is_closed
    await rotating.aclose()
    return {"old_closed": old_closed, "current_closed": current.is_closed}
rotation = asyncio.run(second_loop())

provider_started = False
async def pending_provider():
    global provider_started
    provider_started = True
    await asyncio.Event().wait()

async def cancel_provider():
    client = sdk.Async${className}(${JSON.stringify(origin.url)}, auth=pending_provider)
    task = asyncio.create_task(client.raw.getInherited())
    await asyncio.sleep(0.01)
    task.cancel()
    try:
        await task
    except asyncio.CancelledError:
        return {"cancelled": task.cancelled(), "provider_started": provider_started}
    return {"cancelled": False, "provider_started": provider_started}

print(json.dumps({
    "sync": sync_value,
    "async": asyncio.run(same_origin()),
    "cross_origin": cross_origin,
    "status_error": status_error,
    "rotation": rotation,
    "cancellation": asyncio.run(cancel_provider()),
}))
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        sync: { ok: true },
        async: { ok: true },
        cross_origin: "connection_error",
        status_error: { status: 422, type: "unprocessable_entity" },
        rotation: { old_closed: true, current_closed: true },
        cancellation: { cancelled: true, provider_started: true },
      });
      expect(foreignHits).toBe(0);
      expect(hits).toBe(8);
    } finally {
      await origin.close();
      await foreign.close();
    }
  }, 30_000);

  it("keeps injected clients alive after SSE stream close", async () => {
    const streamSpec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Ticker", version: "1" },
      paths: {
        "/ticks": {
          get: {
            operationId: "streamTicks",
            responses: { "200": { description: "ok", content: { "text/event-stream": { schema: { type: "string" } } } } },
          },
        },
      },
    });
    const { dir, className } = writeKit("ticker.json", streamSpec);
    const server = await listen((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end("id: one\ndata: {\"ok\":true}\n\n");
    });
    try {
      const result = await runPython(dir, `
import asyncio, httpx
import sdk

transport = httpx.Client()
client = sdk.${className}(${JSON.stringify(server.url)}, http_client=transport)
with client.ticks.stream() as stream:
    sync = next(iter(stream))
sync_open = not transport.is_closed

async def run_async():
    transport = httpx.AsyncClient()
    client = sdk.Async${className}(${JSON.stringify(server.url)}, http_client=transport)
    async with client.ticks.stream() as stream:
        async for event in stream:
            value = event
            break
    open_after_stream = not transport.is_closed
    await transport.aclose()
    return {"event": value, "open": open_after_stream}

async_result = asyncio.run(run_async())
print(json.dumps({"sync": {"event": sync, "open": sync_open}, "async": async_result}))
transport.close()
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        sync: { event: { ok: true }, open: true },
        async: { event: { ok: true }, open: true },
      });
    } finally {
      await server.close();
    }
  }, 30_000);

  it("raises GraphqlError for non-empty errors on non-2xx responses and preserves partial data", async () => {
    const schemaPath = resolve("examples/linear/schema.graphql");
    const ir = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-python-graphql-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const className = clientClassName(ir);
    const server = await listen((_request, response) => {
      response.writeHead(400, { "content-type": "application/json", "x-request-id": "gql-1" });
      response.end(JSON.stringify({
        data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] },
        errors: [{ message: "partial failure" }],
      }));
    });
    try {
      const result = await runPython(dir, `
import sdk
client = sdk.${className}(${JSON.stringify(server.url)}, "token", max_retries=0)
try:
    client.raw.issuePriorityValues()
    raise SystemExit("expected GraphqlError")
except sdk.GraphqlError as error:
    print(json.dumps({"status": error.status, "request_id": error.request_id, "partial_data": error.partial_data, "errors": error.errors}))
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        status: 400,
        request_id: "gql-1",
        partial_data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] },
        errors: [{ message: "partial failure" }],
      });
      const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        fileName: "sdk.ts",
      }).outputText;
      writeFileSync(join(dir, "sdk.js"), js);
      const sdk = await import(pathToFileURL(join(dir, "sdk.js")).href) as Record<string, unknown>;
      const Client = sdk[className] as new (options: object) => { raw: { issuePriorityValues(): Promise<unknown> } };
      const client = new Client({ baseUrl: server.url, token: "token", maxRetries: 0 });
      try {
        await client.raw.issuePriorityValues();
        throw new Error("expected TypeScript GraphqlError");
      } catch (error) {
        const GraphqlError = sdk.GraphqlError as abstract new (...args: never[]) => Error;
        expect(error).toBeInstanceOf(GraphqlError);
        expect(error).toMatchObject({
          status: 400,
          requestId: "gql-1",
          partialData: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] },
          errors: [{ message: "partial failure" }],
        });
      }
      // The trace records THIS response, even when it is the first call: a stale or
      // missing lastResponse would attribute the errors to the wrong request.
      expect((client as { lastResponse?: object }).lastResponse).toMatchObject({
        status: 400,
        requestId: "gql-1",
        graphqlErrors: [{ message: "partial failure" }],
      });
    } finally {
      await server.close();
    }
  }, 30_000);

  it.each([
    { name: "missing selected data", status: 200, body: { data: {} } },
    { name: "an empty 204 response", status: 204, body: undefined },
  ])("raises GraphqlError for $name in sync and async clients", async ({ status, body }) => {
    const schemaPath = resolve("examples/linear/schema.graphql");
    const ir = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "lockstep-python-graphql-missing-"));
    writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
    const className = clientClassName(ir);
    const server = await listen((_request, response) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    });
    try {
      const result = await runPython(dir, `
import asyncio
import sdk

client = sdk.${className}(${JSON.stringify(server.url)}, "token", max_retries=0)
try:
    client.raw.issuePriorityValues()
    sync_error = None
except Exception as error:
    sync_error = {"type": type(error).__name__, "status": getattr(error, "status", None)}

async def run_async():
    async with sdk.Async${className}(${JSON.stringify(server.url)}, "token", max_retries=0) as client:
        try:
            await client.raw.issuePriorityValues()
            return None
        except Exception as error:
            return {"type": type(error).__name__, "status": getattr(error, "status", None)}

print(json.dumps({"sync": sync_error, "async": asyncio.run(run_async())}))
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        sync: { type: "GraphqlError", status },
        async: { type: "GraphqlError", status },
      });
    } finally {
      await server.close();
    }
  }, 30_000);

  it("classifies server, decode, and connection failures without exposing credential-like headers", async () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Failure", version: "1" },
      paths: {
        "/status": {
          get: {
            operationId: "getStatus",
            parameters: [{ name: "mode", in: "query", schema: { type: "string" } }],
            responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
          },
        },
      },
    });
    const { dir, className } = writeKit("failure.json", spec);
    let networkAttempts = 0;
    let budgetAttempts = 0;
    const server = await listen((request, response) => {
      if (request.url?.includes("mode=network")) {
        networkAttempts += 1;
        if (networkAttempts === 1) {
          request.socket.destroy();
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ recovered: true }));
        return;
      }
      if (request.url?.includes("mode=budget")) {
        budgetAttempts += 1;
        response.writeHead(503, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "retry later" }));
        return;
      }
      if (request.url?.includes("mode=server")) {
        response.writeHead(503, { "content-type": "application/json", "x-request-id": "server-1", "x-api-key": "response-secret" });
        response.end(JSON.stringify({ error: { code: "unavailable" } }));
        return;
      }
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "decode-1" });
      response.end("{");
    });
    try {
      const result = await runPython(dir, `
import sdk
client = sdk.${className}(${JSON.stringify(server.url)}, max_retries=0)
try:
    client.raw.getStatus({"mode": "server"})
except sdk.InternalServerError as error:
    server_error = {"type": error.type, "status": error.status, "request_id": error.request_id, "header": error.headers.get("x-api-key")}
try:
    client.raw.getStatus({"mode": "decode"})
except sdk.ResponseDecodeError as error:
    decode_error = {"type": error.type, "status": error.status, "cause": type(error.__cause__).__name__}
offline = sdk.${className}("http://127.0.0.1:1", max_retries=0, timeout=0.2)
try:
    offline.raw.getStatus({"mode": "offline"})
except sdk.ApiConnectionError as error:
    connection_error = {"type": error.type, "cause": error.__cause__ is not None}
retrying = sdk.${className}(${JSON.stringify(server.url)}, max_retries=1, backoff=lambda _context: 0, sleep=lambda _delay: None)
recovered = retrying.raw.getStatus({"mode": "network"})
budgeted = sdk.${className}(${JSON.stringify(server.url)}, max_retries=3, backoff=lambda _context: 1.0, sleep=lambda _delay: None, max_elapsed_time=0.05)
try:
    budgeted.raw.getStatus({"mode": "budget"})
except sdk.InternalServerError:
    budget_stopped = True
sdk.random.random = lambda: 0.5
retry_delays = [sdk._retry_delay(0, {}), sdk._retry_delay(3, {})]
print(json.dumps({"server": server_error, "decode": decode_error, "connection": connection_error, "recovered": recovered, "budget_stopped": budget_stopped, "retry_delays": retry_delays}))
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        server: { type: "server_error", status: 503, request_id: "server-1", header: "[REDACTED]" },
        decode: { type: "response_decode_error", status: 200, cause: "JSONDecodeError" },
        connection: { type: "connection_error", cause: true },
        recovered: { recovered: true },
        budget_stopped: true,
        retry_delays: [0.9, 7.2],
      });
      expect(networkAttempts).toBe(2);
      expect(budgetAttempts).toBe(1);
    } finally {
      await server.close();
    }
  }, 30_000);

  it("spends the configured retry budget on replay-safe sync and async timeouts", async () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Slow", version: "1" },
      paths: {
        "/slow": {
          get: {
            operationId: "getSlow",
            responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
          },
        },
      },
    });
    const { dir, className } = writeKit("slow.json", spec);
    let hits = 0;
    const server = await listen((_request, response) => {
      hits += 1;
      setTimeout(() => {
        if (response.destroyed) return;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      }, 100);
    });
    try {
      const result = await runPython(dir, `
import asyncio
import sdk

sync_client = sdk.${className}(${JSON.stringify(server.url)}, timeout=0.03, max_retries=1, backoff=lambda _context: 0, sleep=lambda _delay: None)
try:
    sync_client.raw.getSlow()
    sync = None
except sdk.TimeoutError as error:
    sync = error.type
sync_client.close()

async def run_async():
    client = sdk.Async${className}(${JSON.stringify(server.url)}, timeout=0.03, max_retries=1, backoff=lambda _context: 0, sleep=lambda _delay: None)
    try:
        await client.raw.getSlow()
    except sdk.TimeoutError as error:
        return error.type
    finally:
        await client.aclose()

print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`);
      expect(result.stderr, result.stderr).toBe("");
      expect(JSON.parse(result.stdout)).toEqual({ sync: "timeout", async: "timeout" });
      expect(hits).toBe(4);
    } finally {
      await server.close();
    }
  }, 30_000);
});
