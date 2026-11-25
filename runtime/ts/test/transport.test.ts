import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BaseClient } from "../src/client.ts";
import { AuthProviderError, InternalServerError, NotFoundError, RateLimitError } from "../src/errors.ts";
import { type ScriptedServer, startScriptedServer } from "../src/testing.ts";

// The transport against a real loopback server. Retries sleep through an injected clock so the
// test does not wait; every request and header is read from the socket.

let server: ScriptedServer;
const noWait = { sleep: async () => {} };

before(async () => {
  server = await startScriptedServer((request) => {
    if (request.url.startsWith("/v1/health")) return { status: 200, headers: { "content-type": "application/json", "x-request-id": "req_h" }, body: '{"ok":true,"version":"1"}' };
    if (request.url.startsWith("/v1/flaky")) {
      const attempt = Number(request.headers["x-retry-count"] ?? "0");
      return attempt < 2 ? { status: 503, headers: { "retry-after-ms": "5" }, body: "busy" } : { status: 200, headers: { "content-type": "application/json" }, body: '{"done":true}' };
    }
    if (request.url.startsWith("/v1/missing")) return { status: 404, headers: { "content-type": "application/json", "request-id": "req_404" }, body: '{"error":{"code":"not_found","message":"no such order"}}' };
    if (request.url.startsWith("/v1/limited")) return { status: 429, headers: { "retry-after": "1" }, body: "" };
    if (request.url.startsWith("/v1/text")) return { status: 200, headers: { "content-type": "text/plain" }, body: "plain words" };
    if (request.url.startsWith("/v1/empty")) return { status: 200, headers: { "content-type": "application/json" }, body: "" };
    return { status: 500, body: "unscripted" };
  });
});

after(async () => {
  await server.close();
});

const client = (options: ConstructorParameters<typeof BaseClient>[0] = {}) =>
  new BaseClient({ baseUrl: server.url, apiKey: "sk_test", retryPolicy: noWait, ...options });

test("a GET carries the bearer credential, user agent, accept and query; the request record is redacted", async () => {
  const sdk = client();
  const response = await sdk.execute<{ ok: boolean }>({ method: "GET", path: "/v1/health", query: { verbose: true, skip: undefined }, idempotent: true }).withResponse();
  assert.deepEqual(response.data, { ok: true, version: "1" });
  assert.equal(response.requestId, "req_h");
  const sent = server.requests.at(-1)!;
  assert.equal(sent.url, "/v1/health?verbose=true");
  assert.equal(sent.headers.authorization, "Bearer sk_test");
  assert.equal(sent.headers["user-agent"], "harbor/0.1.0");
  assert.equal(sent.headers.accept, "application/json");
  assert.equal(sdk.lastRequest?.headers.authorization, "[REDACTED]");
});

test("an idempotent call is retried with the attempt header until it succeeds", async () => {
  const before = server.requests.length;
  const value = await client().execute<{ done: boolean }>({ method: "GET", path: "/v1/flaky", idempotent: true });
  assert.deepEqual(value, { done: true });
  const attempts = server.requests.slice(before);
  assert.deepEqual(attempts.map((request) => request.headers["x-retry-count"]), [undefined, "1", "2"]);
});

test("an unsafe call without a key is sent once; with a key it is retried and the key is reused", async () => {
  let before = server.requests.length;
  await assert.rejects(client().execute({ method: "POST", path: "/v1/flaky", body: { a: 1 } }), InternalServerError);
  assert.equal(server.requests.length - before, 1);
  before = server.requests.length;
  await client().execute({ method: "POST", path: "/v1/flaky", body: { a: 1 }, opts: { idempotencyKey: "k_1" } });
  const attempts = server.requests.slice(before);
  assert.equal(attempts.length, 3);
  assert.deepEqual(attempts.map((request) => request.headers["idempotency-key"]), ["k_1", "k_1", "k_1"]);
  assert.equal(attempts[0]!.body, '{"a":1}');
  assert.equal(attempts[0]!.headers["content-type"], "application/json");
});

test("errors: status maps to a class with code, request id and a safe message", async () => {
  const failure = await client().execute({ method: "GET", path: "/v1/missing", idempotent: true }).then(() => undefined, (error: unknown) => error);
  assert.ok(failure instanceof NotFoundError);
  assert.equal(failure.status, 404);
  assert.equal(failure.code, "not_found");
  assert.equal(failure.requestId, "req_404");
  assert.equal(failure.message, "404 req_404 no such order");
  assert.equal(NotFoundError.isInstance(failure), true);
  const limited = await client({ maxRetries: 0 }).execute({ method: "GET", path: "/v1/limited", idempotent: true }).then(() => undefined, (error: unknown) => error);
  assert.ok(limited instanceof RateLimitError);
  assert.equal(limited.retryAfter, 1000);
  assert.equal(limited.retryable, true);
});

test("decode: text stays text, an empty JSON body is undefined, the raw response is reachable", async () => {
  assert.equal(await client().execute<string>({ method: "GET", path: "/v1/text", idempotent: true }), "plain words");
  assert.equal(await client().execute({ method: "GET", path: "/v1/empty", idempotent: true }), undefined);
  const raw = await client().execute({ method: "GET", path: "/v1/health", idempotent: true }).asResponse();
  assert.equal(raw.status, 200);
  assert.deepEqual(await raw.json(), { ok: true, version: "1" });
});

test("auth: a call that needs a credential and has none fails before anything is sent", async () => {
  const before = server.requests.length;
  const anonymous = new BaseClient({ baseUrl: server.url, auth: {} });
  await assert.rejects(anonymous.execute({ method: "GET", path: "/v1/health" }), AuthProviderError);
  assert.equal(server.requests.length, before);
  await anonymous.execute({ method: "GET", path: "/v1/health", auth: [] });
  assert.equal(server.requests.at(-1)!.headers.authorization, undefined);
});
