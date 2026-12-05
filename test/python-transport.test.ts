import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { parseGraphql } from "../src/graphql.js";
import { listen, runPythonProbe, sendJson, writeNativeKit } from "./helpers/native-kit.js";
import type { ApiIR } from "../src/ir.js";

/*
 * design-pr6 6.8: this file drove the old single-file Python transport (positional base_url, token=, auth=
 * providers, headers=, backoff=, sleep=, max_elapsed_time=, client.raw, GraphqlError, sdk._origin,
 * sdk._retry_delay). The native kit vendors its runtime; each assertion is classed:
 *   array items decoded into the declared model, sync, raw and async (b, rewritten below); validate= and
 *     strict_response_validation= (b, replaced by strict_responses); the sdk.py signature text (c)
 *   injected sync and async http_client stays caller-owned, raw responses call-scoped (b, rewritten)
 *   OpenAPI auth alternatives per attempt, query, cookie and header keys, optional auth, the token= query
 *     fallback, missing auth before network (a) auth/or-picks-first-satisfied-alternative, auth/or-falls-to-next-alternative,
 *     auth/api-key-query-placement, auth/api-key-cookie-placement, auth/and-requirement-sends-both,
 *     auth/operation-without-security-sends-nothing, auth/missing-credential-fails-at-construction,
 *     auth/and-requirement-missing-partner-fails-before-send; auth providers and AuthProviderError (b, removed:
 *     CHANGELOG); sdk._origin (c)
 *   same-origin redirect with explicit auth, cross-origin refused (a) security/same-origin-redirect-followed-with-auth,
 *     security/cross-origin-redirect-refused-for-json, security/cross-origin-redirect-drops-credentials
 *   422 exported and raised (b, rewritten); owned async client across two event loops (b, rewritten on behavior,
 *     not the private _http); task cancellation preserved (b, rewritten without an auth provider)
 *   injected clients alive after a stream closes (b, rewritten)
 *   GraphQL errors on a non-2xx with partial data (b: a non-2xx stays a status error whose body is the envelope,
 *     DECISIONS 2026-08-25; GraphqlError removed, CHANGELOG); missing data and 204 (b, ResponseDecodeError)
 *   server, decode and connection failures and a redacted credential-like response header (b, rewritten; also
 *     errors/status-500-server-retryable, decode/malformed-json-is-decode, errors/connection-error); network retry
 *     (a) retry/connection-reset-then-200; backoff=, sleep=, max_elapsed_time=, _retry_delay (b, removed: the
 *     contract's backoff and budget, pure/backoff, retry/backoff-within-bounds, retry/budget-caps-retries)
 *   replay-safe timeouts spend the retry budget, sync and async (b, rewritten; also
 *     timeout/per-attempt-timeout-then-retry-succeeds, timeout/every-attempt-times-out)
 */

function writeKit(name: string, source: string): { dir: string; className: string } {
  const ir = parseOpenApi(name, source);
  return { dir: writeNativeKit(ir, "lockstep-python-transport-").dir, className: clientClassName(ir) };
}

function graphqlKit(): { dir: string; className: string } {
  const schemaPath = resolve("examples/linear/schema.graphql");
  const ir: ApiIR = parseGraphql(schemaPath, readFileSync(schemaPath, "utf8"));
  return { dir: writeNativeKit(ir, "lockstep-python-graphql-").dir, className: clientClassName(ir) };
}

async function probe(dir: string, source: string): Promise<unknown> {
  const result = await runPythonProbe(dir, source);
  expect(result.stderr, result.stderr).toBe("");
  expect(result.code).toBe(0);
  return JSON.parse(result.stdout);
}

describe("generated Python transport", () => {
  it("validates array response items into the declared model in sync and async clients", async () => {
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
    const server = await listen((_request, response) => sendJson(response, 200, [{ id: "w1", count: 7 }]));
    try {
      expect(await probe(dir, `
import asyncio
import sdk

def shape(values):
    return {"model": isinstance(values[0], sdk.BaseModel), "type": type(values[0]).__name__, "count": values[0].count}

client = sdk.${className}(base_url=${JSON.stringify(server.url)})
sync_items = client.widgets.list()
raw = client.widgets.with_raw_response.list()

async def run_async():
    async with sdk.Async${className}(base_url=${JSON.stringify(server.url)}) as client:
        return shape(await client.widgets.list())

strict = sdk.${className}(base_url=${JSON.stringify(server.url)}, strict_responses=True)
print(json.dumps({
    "sync": shape(sync_items),
    "raw": shape(raw.parse()),
    "async": asyncio.run(run_async()),
    "strict": shape(strict.widgets.list()),
}))
`)).toEqual({
        sync: { model: true, type: expect.any(String), count: 7 },
        raw: { model: true, type: expect.any(String), count: 7 },
        async: { model: true, type: expect.any(String), count: 7 },
        strict: { model: true, type: expect.any(String), count: 7 },
      });
    } finally {
      await server.close();
    }
  }, 30_000);

  it("keeps injected sync and async clients caller-owned and returns call-scoped raw responses", async () => {
    const harbor = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
    const { dir, className } = writeKit("harbor", harbor);
    const server = await listen((_request, response) => {
      sendJson(response, 200, { id: "c1", email: "a@example.test", name: "A", created_at: "now", phone: null }, { "x-request-id": "req-1" });
    });
    try {
      expect(await probe(dir, `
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
client = sdk.${className}(base_url=${JSON.stringify(server.url)}, api_key="token", http_client=sync_transport)
raw = client.customers.with_raw_response.get("c1")
client.close()
client.close()

async def run_async():
    transport = TrackingAsyncClient()
    client = sdk.Async${className}(base_url=${JSON.stringify(server.url)}, api_key="token", http_client=transport)
    raw = await client.customers.with_raw_response.get("c1")
    await client.close()
    await client.close()
    result = {"status": raw.status_code, "request_id": raw.request_id, "id": raw.parse().id, "close_calls": transport.close_calls}
    await transport.aclose()
    return result

async_result = asyncio.run(run_async())
print(json.dumps({
    "sync": {"status": raw.status_code, "request_id": raw.request_id, "id": raw.parse().id, "close_calls": sync_transport.close_calls},
    "async": async_result,
}))
sync_transport.close()
`)).toEqual({
        sync: { status: 200, request_id: "req-1", id: "c1", close_calls: 0 },
        async: { status: 200, request_id: "req-1", id: "c1", close_calls: 0 },
      });
    } finally {
      await server.close();
    }
  }, 30_000);

  it("exports 422, keeps an owned async client across event loops, and preserves task cancellation", async () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Loops", version: "1" },
      paths: {
        "/public": { get: { operationId: "getPublic", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
        "/unprocessable": { get: { operationId: "getUnprocessable", responses: { "200": { description: "ok" }, "422": { description: "invalid" } } } },
        "/hang": { get: { operationId: "getHang", responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } } } },
      },
    });
    const { dir, className } = writeKit("loops.json", spec);
    let hits = 0;
    const server = await listen((request, response) => {
      hits += 1;
      const path = new URL(request.url ?? "/", "http://local").pathname;
      if (path === "/hang") return;
      if (path === "/unprocessable") sendJson(response, 422, { error: "invalid" });
      else sendJson(response, 200, { ok: true });
    });
    try {
      const url = JSON.stringify(server.url);
      const resources = await probe(dir, `
import sdk
client = sdk.${className}(base_url=${url})
print(json.dumps(sorted(name for name in dir(client) if not name.startswith("_") and type(getattr(client, name)).__name__.endswith("Resource"))))
`) as string[];
      expect(resources.length).toBeGreaterThan(0);
      expect(await probe(dir, `
import asyncio
import sdk

def resource(client, wire):
    for name in ${JSON.stringify(resources)}:
        owner = getattr(client, name)
        for method in ("get", "list", "retrieve"):
            fn = getattr(owner, method, None)
            if callable(fn) and wire in (getattr(fn, "__doc__", "") or ""):
                return fn
    raise AttributeError(wire)

plain = sdk.${className}(base_url=${url})
try:
    resource(plain, "/unprocessable")()
    status_error = None
except sdk.UnprocessableEntityError as error:
    status_error = {"status": error.status, "kind": error.kind}
plain.close()

rotating = sdk.Async${className}(base_url=${url})
async def once():
    return (await resource(rotating, "/public")()).to_dict()
first = asyncio.run(once())
second = asyncio.run(once())

async def cancel():
    client = sdk.Async${className}(base_url=${url}, max_retries=0)
    task = asyncio.ensure_future(resource(client, "/hang")())
    await asyncio.sleep(0.2)
    task.cancel()
    try:
        await task
        outcome = "returned"
    except asyncio.CancelledError:
        outcome = "cancelled"
    except Exception as error:
        outcome = type(error).__name__
    try:
        await asyncio.wait_for(resource(client, "/hang")(), 0.2)
        timed = "returned"
    except asyncio.TimeoutError:
        timed = "TimeoutError"
    except Exception as error:
        timed = type(error).__name__
    return {"task": outcome, "cancelled": task.cancelled(), "wait_for": timed}

print(json.dumps({"status_error": status_error, "loops": [first, second], "cancellation": asyncio.run(cancel())}))
`)).toEqual({
        status_error: { status: 422, kind: "unprocessable" },
        loops: [{ ok: true }, { ok: true }],
        cancellation: { task: "cancelled", cancelled: true, wait_for: "TimeoutError" },
      });
      expect(hits).toBe(5);
    } finally {
      await server.close();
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
      expect(await probe(dir, `
import asyncio, httpx
import sdk

transport = httpx.Client()
client = sdk.${className}(base_url=${JSON.stringify(server.url)}, http_client=transport)
with client.ticks.list() as stream:
    sync = next(iter(stream))
sync_open = not transport.is_closed

async def run_async():
    transport = httpx.AsyncClient()
    client = sdk.Async${className}(base_url=${JSON.stringify(server.url)}, http_client=transport)
    async with await client.ticks.list() as stream:
        async for event in stream:
            value = event
            break
    open_after_stream = not transport.is_closed
    await transport.aclose()
    return {"event": value, "open": open_after_stream}

async_result = asyncio.run(run_async())
print(json.dumps({"sync": {"event": sync, "open": sync_open}, "async": async_result}))
transport.close()
`)).toEqual({
        sync: { event: { ok: true }, open: true },
        async: { event: { ok: true }, open: true },
      });
    } finally {
      await server.close();
    }
  }, 30_000);

  it("raises a status error carrying the GraphQL envelope for errors on a non-2xx response", async () => {
    const { dir, className } = graphqlKit();
    const server = await listen((_request, response) => {
      sendJson(response, 400, {
        data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] },
        errors: [{ message: "partial failure" }],
      }, { "x-request-id": "gql-1" });
    });
    try {
      expect(await probe(dir, `
import sdk
client = sdk.${className}(base_url=${JSON.stringify(server.url)}, api_key="token", max_retries=0)
try:
    client.issue_priority_values.issue_priority_values()
    raise SystemExit("expected an error")
except sdk.BadRequestError as error:
    print(json.dumps({"status": error.status, "request_id": error.request_id, "body": error.body}))
`)).toEqual({
        status: 400,
        request_id: "gql-1",
        body: { data: { issuePriorityValues: [{ priority: 1, label: "Urgent" }] }, errors: [{ message: "partial failure" }] },
      });
    } finally {
      await server.close();
    }
  }, 30_000);

  it.each([
    { name: "missing selected data", status: 200, body: { data: {} } },
    { name: "an empty 204 response", status: 204, body: undefined },
  ])("raises ResponseDecodeError for $name in sync and async clients", async ({ status, body }) => {
    const { dir, className } = graphqlKit();
    const server = await listen((_request, response) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    });
    try {
      expect(await probe(dir, `
import asyncio
import sdk

client = sdk.${className}(base_url=${JSON.stringify(server.url)}, api_key="token", max_retries=0)
try:
    client.issue_priority_values.issue_priority_values()
    sync_error = None
except Exception as error:
    sync_error = {"type": type(error).__name__, "status": getattr(error, "status", None)}

async def run_async():
    async with sdk.Async${className}(base_url=${JSON.stringify(server.url)}, api_key="token", max_retries=0) as client:
        try:
            await client.issue_priority_values.issue_priority_values()
            return None
        except Exception as error:
            return {"type": type(error).__name__, "status": getattr(error, "status", None)}

print(json.dumps({"sync": sync_error, "async": asyncio.run(run_async())}))
`)).toEqual({
        sync: { type: "ResponseDecodeError", status },
        async: { type: "ResponseDecodeError", status },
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
    const server = await listen((request, response) => {
      if (request.url?.includes("mode=network")) {
        networkAttempts += 1;
        if (networkAttempts === 1) {
          request.socket.destroy();
          return;
        }
        sendJson(response, 200, { recovered: true });
        return;
      }
      if (request.url?.includes("mode=server")) {
        sendJson(response, 503, { error: { code: "unavailable" } }, { "x-request-id": "server-1", "x-api-key": "response-secret" });
        return;
      }
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "decode-1" });
      response.end("{");
    });
    try {
      expect(await probe(dir, `
import sdk
client = sdk.${className}(base_url=${JSON.stringify(server.url)}, max_retries=0)
owner = [getattr(client, name) for name in dir(client) if not name.startswith("_") and type(getattr(client, name)).__name__.endswith("Resource")][0]
get = getattr(owner, "get", None) or getattr(owner, "list")
try:
    get(mode="server")
except sdk.InternalServerError as error:
    server_error = {"kind": error.kind, "status": error.status, "request_id": error.request_id, "header": error.headers.get("x-api-key"), "secret_in_text": "response-secret" in str(error)}
try:
    get(mode="decode")
except sdk.ResponseDecodeError as error:
    decode_error = {"kind": error.kind, "status": error.status, "cause": type(error.__cause__).__name__}
offline = sdk.${className}(base_url="http://127.0.0.1:1", max_retries=0, timeout=0.2)
offline_owner = [getattr(offline, name) for name in dir(offline) if not name.startswith("_") and type(getattr(offline, name)).__name__.endswith("Resource")][0]
try:
    (getattr(offline_owner, "get", None) or getattr(offline_owner, "list"))(mode="offline")
except sdk.ApiConnectionError as error:
    connection_error = {"kind": error.kind, "cause": error.__cause__ is not None}
retrying = sdk.${className}(base_url=${JSON.stringify(server.url)}, max_retries=1)
retry_owner = [getattr(retrying, name) for name in dir(retrying) if not name.startswith("_") and type(getattr(retrying, name)).__name__.endswith("Resource")][0]
recovered = (getattr(retry_owner, "get", None) or getattr(retry_owner, "list"))(mode="network")
print(json.dumps({"server": server_error, "decode": decode_error, "connection": connection_error, "recovered": recovered.to_dict() if hasattr(recovered, "to_dict") else recovered}))
`)).toEqual({
        server: { kind: "server", status: 503, request_id: "server-1", header: "[REDACTED]", secret_in_text: false },
        decode: { kind: "decode", status: 200, cause: "JSONDecodeError" },
        connection: { kind: "connection", cause: true },
        recovered: { recovered: true },
      });
      expect(networkAttempts).toBe(2);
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
        sendJson(response, 200, { ok: true });
      }, 300);
    });
    try {
      expect(await probe(dir, `
import asyncio
import sdk

def slow(client):
    owner = [getattr(client, name) for name in dir(client) if not name.startswith("_") and type(getattr(client, name)).__name__.endswith("Resource")][0]
    return getattr(owner, "get", None) or getattr(owner, "list")

sync_client = sdk.${className}(base_url=${JSON.stringify(server.url)}, timeout=0.05, max_retries=1)
try:
    slow(sync_client)()
    sync = None
except sdk.ApiTimeoutError as error:
    sync = error.kind
sync_client.close()

async def run_async():
    client = sdk.Async${className}(base_url=${JSON.stringify(server.url)}, timeout=0.05, max_retries=1)
    try:
        await slow(client)()
    except sdk.ApiTimeoutError as error:
        return error.kind
    finally:
        await client.close()

print(json.dumps({"sync": sync, "async": asyncio.run(run_async())}))
`)).toEqual({ sync: "timeout", async: "timeout" });
      expect(hits).toBe(4);
    } finally {
      await server.close();
    }
  }, 30_000);
});
