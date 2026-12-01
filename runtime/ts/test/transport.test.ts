import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BaseClient, type BaseClientExtras } from "../src/client.ts";
import { CONSTANTS } from "../src/constants.ts";
import { JSON_NULL, type ClientOptions, type KitConstants, type OperationDescriptor } from "../src/descriptor.ts";
import { ApiConnectionError, ApiError, InternalServerError, LogicalError, MissingCredentialError, NotFoundError, RedirectRefusedError, RequestAbortedError, ResponseDecodeError, ValidationError } from "../src/errors.ts";
import type { Logger } from "../src/log.ts";
import type { SpanLike, TracerLike } from "../src/otel.ts";
import { type ScriptedResponse, type ScriptedServer, type RecordedRequest, startScriptedServer } from "../src/testing.ts";

// BaseClient against real loopback sockets (src/testing.ts): every header, query and body below is read
// from what reached the server. Retry sleeps go through an injected sleep so the suite does not wait.

let server: ScriptedServer;
let other: ScriptedServer;
let routes: (request: RecordedRequest, index: number) => ScriptedResponse | undefined = () => undefined;
const json = (body: unknown, headers: Record<string, string> = {}, status = 200): ScriptedResponse => ({ status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

before(async () => {
  server = await startScriptedServer((request, index) => routes(request, index) ?? { status: 599, body: "unscripted" });
  other = await startScriptedServer((request) => request.headers.authorization ? { status: 403, body: "credential leaked" } : { status: 200, headers: { "content-type": "application/octet-stream" }, body: "blob" });
});
after(async () => {
  await server.close();
  await other.close();
});

class Client extends BaseClient {
  constructor(options: ClientOptions = {}, constants: KitConstants = CONSTANTS, extras?: BaseClientExtras) {
    super({ baseUrl: server.url, sleep: async () => undefined, ...options }, constants, extras);
  }
}
const since = (mark: number): RecordedRequest[] => server.requests.slice(mark);
const op = (rest: Partial<OperationDescriptor> & Pick<OperationDescriptor, "path">): OperationDescriptor => ({ id: "items.get", key: `GET ${rest.path}`, method: "get", fields: [], response: { kind: "json" }, retry: "safe", ...rest });
const silent: Logger = { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined };

const get = op({ path: "/v1/items/{id}", fields: [{ wire: "id", in: "path" }] });
const create = { id: "items.create", key: "POST /v1/items", method: "post", path: "/v1/items", fields: [], body: { encoding: "json", contentType: "application/json" }, response: { kind: "json" }, retry: "with-key", idempotency: { header: "Idempotency-Key", mint: false } } as const satisfies OperationDescriptor;

test("a call sends credential, user agent, platform headers and accept; the request id is on the result", async () => {
  routes = (request) => (request.url.startsWith("/v1/items/a%2Fb") ? { status: 200, headers: { "content-type": "application/json", "x-request-id": "req_1" }, body: '{"id":"a/b","big":9007199254740993}' } : undefined);
  const mark = server.requests.length;
  const result = await new Client({ apiKey: "sk_test" }).call<{ id: string; big: string }>(get, { path: ["a/b"] }).withResponse();
  assert.deepEqual(result.data, { id: "a/b", big: "9007199254740993" });
  assert.equal(result.requestId, "req_1");
  const [sent] = since(mark);
  assert.equal(sent!.headers.authorization, "Bearer sk_test");
  assert.equal(sent!.headers["user-agent"], "harbor-ts/0.1.0");
  assert.equal(sent!.headers["x-harbor-client-lang"], "js");
  assert.equal(sent!.headers["x-harbor-client-package-version"], "0.1.0");
  assert.equal(sent!.headers["x-harbor-client-runtime"], "node");
  assert.equal(sent!.headers.accept, "application/json");
});

test("no state is shared between concurrent calls: each result carries its own request id", async () => {
  routes = (request, index) => (request.url === "/v1/items/c" ? { ...json({ n: index }, { "x-request-id": `req_${index}` }), delayMs: 50 } : undefined);
  const client = new Client({ apiKey: "k" });
  const [a, b] = await Promise.all([client.call(get, { path: ["c"] }).withResponse(), client.call(get, { path: ["c"] }).withResponse()]);
  assert.notEqual(a.requestId, b.requestId);
  assert.equal(a.requestId, `req_${(a.data as { n: number }).n}`);
  assert.equal("lastResponse" in client, false);
});

test("retries: a safe call retries with the attempt header; an unsafe call without a key is sent once; a caller key is reused", async () => {
  let count = 0;
  routes = (request) => {
    if (!request.url.startsWith("/v1/items")) return undefined;
    count += 1;
    return count % 3 ? json({ error: { type: "busy", message: "busy" } }, {}, 503) : json({ ok: true });
  };
  let mark = server.requests.length;
  assert.deepEqual(await new Client({ apiKey: "k" }).call(get, { path: ["r"] }), { ok: true });
  assert.deepEqual(since(mark).map((request) => request.headers["x-retry-count"]), [undefined, "1", "2"]);
  count = 0;
  mark = server.requests.length;
  await assert.rejects(new Client({ apiKey: "k" }).call(create, { body: { a: 1 } }), InternalServerError);
  assert.equal(since(mark).length, 1);
  assert.equal(since(mark)[0]!.headers["idempotency-key"], undefined);
  count = 0;
  mark = server.requests.length;
  await new Client({ apiKey: "k" }).call(create, { body: { a: 1 } }, { idempotencyKey: "ik_1" });
  assert.deepEqual(since(mark).map((request) => request.headers["idempotency-key"]), ["ik_1", "ik_1", "ik_1"]);
});

test("when-declared mode: one minted key per call, reused on every attempt; the key source can be replaced", async () => {
  let count = 0;
  routes = (request) => (request.url === "/v1/items" ? (++count % 2 ? json({ error: "busy" }, {}, 500) : json({ ok: true })) : undefined);
  const minting = { ...create, idempotency: { header: "Idempotency-Key", mint: true } } as const satisfies OperationDescriptor;
  let mark = server.requests.length;
  await new Client({ apiKey: "k" }).call(minting, { body: {} });
  const keys = since(mark).map((request) => request.headers["idempotency-key"]);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.match(keys[0]!, /^harbor-retry-[0-9a-f-]{36}$/);
  mark = server.requests.length;
  await new Client({ apiKey: "k", idempotencyKey: () => "custom-key" }).call(minting, { body: {} });
  assert.deepEqual(since(mark).map((request) => request.headers["idempotency-key"]), ["custom-key", "custom-key"]);
});

test("errors: kind classes, generated per-code classes, request id, and the sent credential is never in the message", async () => {
  routes = (request) => (request.url === "/v1/items/missing" ? json({ error: { code: "no_item", message: "the key sk_secret_77 has no item" } }, { "request-id": "req_404" }, 404) : undefined);
  class NoItemError extends NotFoundError {}
  const failure = await new Client({ apiKey: "sk_secret_77" }).call(get, { path: ["missing"] }).then(() => undefined, (error: unknown) => error);
  assert.ok(failure instanceof NotFoundError);
  assert.equal(failure.kind, "not-found");
  assert.equal(failure.code, "no_item");
  assert.equal(failure.requestId, "req_404");
  assert.equal(failure.retryable, false);
  assert.equal(failure.message, "404 no_item: the key [REDACTED] has no item (request id req_404)");
  assert.equal(JSON.stringify(failure.body).includes("sk_secret_77"), false);
  assert.equal(ApiError.isInstance(failure), true);
  const typed = await new Client({ apiKey: "k" }, CONSTANTS, { errorCodes: { no_item: NoItemError } }).call(get, { path: ["missing"] }).then(() => undefined, (error: unknown) => error);
  assert.ok(typed instanceof NoItemError);
  await assert.rejects(new Client({ apiKey: "k" }).call(get, { path: [".."] }), ValidationError);
});

test("hooks run in order, beforeRequest may replace the request; options headers, query and null deletion", async () => {
  let count = 0;
  routes = (request) => (request.url.startsWith("/v1/items/h") ? (++count === 1 ? json({ error: "busy" }, {}, 503) : json({ ok: true })) : undefined);
  const calls: string[] = [];
  const client = new Client({
    apiKey: "k",
    defaultHeaders: { "x-team": "core", "x-gone": "1" },
    defaultQuery: { region: "eu" },
    hooks: {
      beforeRequest: (ctx, request) => {
        calls.push(`before ${ctx.operationId} ${ctx.attempt}`);
        const headers = new Headers(request.headers);
        headers.set("x-hooked", "yes");
        return new Request(request, { headers });
      },
      afterResponse: (ctx, response) => {
        calls.push(`after ${ctx.attempt} ${response.status}`);
      },
      onRetry: (_ctx, info) => calls.push(`retry ${info.attempt} ${info.reason}`),
    },
  });
  const mark = server.requests.length;
  await client.call(get, { path: ["h"] }, { headers: { "x-gone": null, "x-extra": "one" }, query: { trace: "on" } });
  assert.deepEqual(calls, ["before items.get 0", "after 0 503", "retry 1 status 503", "before items.get 1", "after 1 200"]);
  const sent = since(mark).at(-1)!;
  assert.equal(sent.headers["x-hooked"], "yes");
  assert.equal(sent.headers["x-team"], "core");
  assert.equal(sent.headers["x-gone"], undefined);
  assert.equal(sent.headers["x-extra"], "one");
  assert.equal(sent.url, "/v1/items/h?region=eu&trace=on");
  const errors: string[] = [];
  routes = () => json({ error: "gone" }, {}, 410);
  await assert.rejects(new Client({ apiKey: "k", hooks: { onError: (ctx, error) => errors.push(`${ctx.operationId} ${error.status}`) } }).call(get, { path: ["x"] }));
  assert.deepEqual(errors, ["items.get 410"]);
});

test("logger: debug lines are redacted, <PREFIX>_LOG sets the default level, an explicit level wins", async () => {
  routes = () => json({ ok: true });
  const lines: string[] = [];
  const logger: Logger = { error: (line) => lines.push(line), warn: (line) => lines.push(line), info: (line) => lines.push(line), debug: (line, details) => lines.push(`${line} ${JSON.stringify(details ?? {})}`) };
  process.env.HARBOR_LOG = "debug";
  await new Client({ apiKey: "sk_log_secret", logger }).call(get, { path: ["l"] });
  delete process.env.HARBOR_LOG;
  assert.ok(lines.some((line) => line.includes("GET http://127.0.0.1")));
  assert.equal(lines.join("\n").includes("sk_log_secret"), false);
  lines.length = 0;
  await new Client({ apiKey: "k", logger }).call(get, { path: ["l"] });
  assert.deepEqual(lines, []);
  await new Client({ apiKey: "k", logger, logLevel: "debug" }).call(get, { path: ["l"] });
  assert.ok(lines.length > 0);
});

test("platform headers off, API version pinned and overridden, deprecation warned once per operation", async () => {
  routes = () => json({ ok: true }, { deprecation: "true", sunset: "Sat, 31 Dec 2033 23:59:59 GMT" });
  const { platformHeaderPrefix: _drop, ...noPlatform } = { ...CONSTANTS, apiVersion: { header: "X-Api-Version", value: "2024-06-01" } };
  void _drop;
  const warnings: string[] = [];
  const logger: Logger = { ...silent, warn: (line) => warnings.push(line) };
  const client = new Client({ apiKey: "k", logger }, noPlatform);
  let mark = server.requests.length;
  await client.call(get, { path: ["v"] });
  await client.call(get, { path: ["v"] });
  assert.equal(since(mark)[0]!.headers["x-api-version"], "2024-06-01");
  assert.equal(Object.keys(since(mark)[0]!.headers).some((name) => name.startsWith("x-harbor-client-")), false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /deprecated.*2033/);
  mark = server.requests.length;
  await new Client({ apiKey: "k", logger: silent, apiVersion: "2025-01-01" }, noPlatform).call(op({ path: "/v1/old", deprecated: "use /v1/new" }));
  assert.equal(since(mark)[0]!.headers["x-api-version"], "2025-01-01");
});

test("withOptions returns a copy; the original keeps its options", async () => {
  routes = () => json({ ok: true });
  const original = new Client({ apiKey: "k" });
  const derived = original.withOptions({ defaultHeaders: { "x-derived": "yes" } });
  const mark = server.requests.length;
  await derived.call(get, { path: ["w"] });
  await original.call(get, { path: ["w"] });
  assert.deepEqual(since(mark).map((request) => request.headers["x-derived"]), ["yes", undefined]);
  assert.ok(derived instanceof Client);
});

test("OAuth client credentials: fetched once, cached, single flight, refreshed when expired, a 401 drops the token and retries once", async () => {
  let token = 0;
  let expiresIn = 3600;
  routes = (request) => {
    if (request.url === "/oauth/token") {
      assert.match(request.body, /grant_type=client_credentials/);
      return { ...json({ access_token: `tok_${++token}`, token_type: "bearer", expires_in: expiresIn }), delayMs: 30 };
    }
    if (request.url === "/v1/items/o") return request.headers.authorization === "Bearer tok_bad" ? json({ error: "expired" }, {}, 401) : json({ auth: request.headers.authorization });
    if (request.url === "/v1/items/denied") return json({ error: "no" }, {}, 401);
    return undefined;
  };
  const oauth = { ...CONSTANTS, authSchemes: [{ id: "oauth", placement: "bearer" as const, env: "HARBOR_API_KEY" }], defaultAuth: [["oauth"]], authRequired: true, oauth: { tokenUrl: "/oauth/token", scopes: [], clientIdEnv: "HARBOR_CLIENT_ID", clientSecretEnv: "HARBOR_CLIENT_SECRET" } };
  const client = new Client({ clientId: "cid", clientSecret: "csec" }, oauth);
  let mark = server.requests.length;
  await Promise.all([client.call(get, { path: ["o"] }), client.call(get, { path: ["o"] })]);
  await client.call(get, { path: ["o"] });
  assert.deepEqual(since(mark).map((request) => request.url), ["/oauth/token", "/v1/items/o", "/v1/items/o", "/v1/items/o"]);
  assert.deepEqual(since(mark).slice(1).map((request) => request.headers.authorization), ["Bearer tok_1", "Bearer tok_1", "Bearer tok_1"]);
  expiresIn = 10;
  const short = new Client({ clientId: "cid", clientSecret: "csec" }, oauth);
  mark = server.requests.length;
  await short.call(get, { path: ["o"] });
  await short.call(get, { path: ["o"] });
  assert.deepEqual(since(mark).map((request) => request.url), ["/oauth/token", "/v1/items/o", "/oauth/token", "/v1/items/o"]);
  mark = server.requests.length;
  await assert.rejects(new Client({ clientId: "cid", clientSecret: "csec_9", maxRetries: 0 }, oauth).call(get, { path: ["denied"] }), (error: unknown) => error instanceof ApiError && error.status === 401 && !error.message.includes("csec_9"));
  assert.deepEqual(since(mark).map((request) => request.url), ["/oauth/token", "/v1/items/denied", "/oauth/token", "/v1/items/denied"]);
});

test("construction fails with MissingCredentialError naming the option and the variable when the API needs a credential", () => {
  const required = { ...CONSTANTS, authRequired: true };
  delete process.env.HARBOR_API_KEY;
  assert.throws(() => new Client({}, required), (error: unknown) => error instanceof MissingCredentialError && /apiKey/.test(error.message) && /HARBOR_API_KEY/.test(error.message));
  process.env.HARBOR_API_KEY = "from_env";
  assert.doesNotThrow(() => new Client({}, required));
  delete process.env.HARBOR_API_KEY;
});

test("the tracer gets a span per call and per attempt; a broken tracer does not fail the call", async () => {
  let count = 0;
  routes = (request) => (request.url === "/v1/items/t" ? (++count === 1 ? json({ e: 1 }, {}, 500) : json({ ok: true })) : undefined);
  const spans: Array<{ name: string; attributes: Record<string, unknown>; ended: boolean }> = [];
  const tracer: TracerLike = {
    startSpan(name, options) {
      const span = { name, attributes: { ...options?.attributes } as Record<string, unknown>, ended: false };
      spans.push(span);
      const like: SpanLike = { setAttribute: (key, value) => { span.attributes[key] = value; }, end: () => { span.ended = true; } };
      return like;
    },
  };
  await new Client({ apiKey: "k", tracer }).call(get, { path: ["t"] });
  assert.deepEqual(spans.map((span) => span.name), ["harbor.items.get", "harbor.items.get attempt", "harbor.items.get attempt"]);
  assert.ok(spans.every((span) => span.ended));
  assert.equal(spans[0]!.attributes["lockstep.attempts"], 2);
  const broken: TracerLike = { startSpan: () => { throw new Error("tracer down"); } };
  assert.deepEqual(await new Client({ apiKey: "k", tracer: broken }).call(get, { path: ["t"] }), { ok: true });
});

test("a caller abort is not retried; a reset connection is a connection error", async () => {
  routes = (request) => (request.url === "/v1/items/slow" ? { ...json({ ok: true }), delayMs: 2000 } : request.url === "/v1/items/reset" ? { reset: true } : undefined);
  const controller = new AbortController();
  const mark = server.requests.length;
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(new Client({ apiKey: "k" }).call(get, { path: ["slow"] }, { signal: controller.signal }), RequestAbortedError);
  assert.equal(since(mark).length, 1);
  await assert.rejects(new Client({ apiKey: "k", maxRetries: 0 }).call(get, { path: ["reset"] }), ApiConnectionError);
});

test("redirects: same origin followed with the credential, another origin followed only for a download and without it", async () => {
  routes = (request) => {
    if (request.url === "/v1/report") return { status: 302, headers: { location: "/v1/report/latest" } };
    if (request.url === "/v1/report/latest") return json({ auth: request.headers.authorization });
    if (request.url === "/v1/files/f") return { status: 302, headers: { location: `${other.url}/blob` } };
    if (request.url === "/v1/away") return { status: 307, headers: { location: `${other.url}/away` } };
    return undefined;
  };
  const client = new Client({ apiKey: "sk_r" });
  assert.deepEqual(await client.call(op({ path: "/v1/report" })), { auth: "Bearer sk_r" });
  const download = await client.call<Response>(op({ path: "/v1/files/f", response: { kind: "bytes" } }));
  assert.equal(await download.text(), "blob");
  const before = other.requests.length;
  await assert.rejects(client.call(op({ path: "/v1/away" })), RedirectRefusedError);
  assert.equal(other.requests.length, before);
});

test("lists: lazy, every item across pages, bounded toArray, and a page token resumes", async () => {
  routes = (request) => {
    if (!request.url.startsWith("/v1/pages")) return undefined;
    const cursor = new URL(request.url, "http://x").searchParams.get("cursor");
    return cursor === "c2" ? json({ data: [{ id: 3 }], next: null }) : json({ data: [{ id: 1 }, { id: 2 }], next: "c2" });
  };
  const list = op({ path: "/v1/pages", fields: [{ wire: "cursor", in: "query" }], page: { items: ["data"], step: { kind: "cursor", param: { in: "query", name: "cursor" }, next: ["next"] } } });
  const client = new Client({ apiKey: "k" });
  let mark = server.requests.length;
  const pending = client.list<{ id: number }>(list);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(since(mark).length, 0);
  const ids: number[] = [];
  for await (const item of pending) ids.push(item.id);
  assert.deepEqual(ids, [1, 2, 3]);
  assert.deepEqual((await client.list<{ id: number }>(list).toArray({ limit: 2 })).map((item) => item.id), [1, 2]);
  const first = await client.list<{ id: number }>(list);
  assert.equal(first.hasNextPage(), true);
  const token = first.nextPageToken()!;
  mark = server.requests.length;
  const resumed = await client.list<{ id: number }>(list, {}, { pageToken: token });
  assert.deepEqual(resumed.items, [{ id: 3 }]);
  assert.equal(resumed.nextPageToken(), null);
  assert.equal(since(mark)[0]!.url, "/v1/pages?cursor=c2");
});

test("decode by content type: an undeclared binary body is bytes, text is text, malformed JSON is a decode error", async () => {
  routes = (request) => {
    if (request.url === "/v1/bin") return { status: 200, headers: { "content-type": "application/octet-stream" }, body: new Uint8Array([0, 255, 1]) };
    if (request.url === "/v1/txt") return { status: 200, headers: { "content-type": "text/plain" }, body: "words" };
    if (request.url === "/v1/bad") return { status: 200, headers: { "content-type": "application/json" }, body: '{"a":' };
    return undefined;
  };
  const client = new Client({ apiKey: "k" });
  assert.deepEqual(await client.call(op({ path: "/v1/bin" })), new Uint8Array([0, 255, 1]));
  assert.equal(await client.call(op({ path: "/v1/txt" })), "words");
  await assert.rejects(client.call(op({ path: "/v1/bad" })), (error: unknown) => error instanceof ApiError && error.kind === "decode");
  const raw = await client.call(op({ path: "/v1/txt" })).asResponse();
  assert.equal(await raw.text(), "words");
});

test("request(): the untyped escape hatch keeps auth, query and errors", async () => {
  routes = (request) => (request.url.startsWith("/v1/raw") ? json({ url: request.url, auth: request.headers.authorization }) : undefined);
  assert.deepEqual(await new Client({ apiKey: "k" }).request("GET", "/v1/raw", { query: { a: 1 } }), { url: "/v1/raw?a=1", auth: "Bearer k" });
});

test("lists: a next request equal to the one just sent ends the list (repeat guard)", async () => {
  routes = (request) => (request.url.startsWith("/v1/loop") ? json({ data: [{ id: request.url }], next: "loop" }) : undefined);
  const list = op({ path: "/v1/loop", fields: [{ wire: "cursor", in: "query" }], page: { items: ["data"], step: { kind: "cursor", param: { in: "query", name: "cursor" }, next: ["next"] } } });
  const mark = server.requests.length;
  const items = await new Client({ apiKey: "k" }).list<{ id: string }>(list).toArray({ limit: 100 });
  assert.deepEqual(items.map((item) => item.id), ["/v1/loop", "/v1/loop?cursor=loop"]);
  assert.equal(since(mark).length, 2);
});

test("lists: a cursor cycle (B, A, B) fails closed as a decode error on the first repeated request, after the items read", async () => {
  routes = (request) => {
    if (!request.url.startsWith("/v1/cycle")) return undefined;
    const cursor = new URL(request.url, "http://x").searchParams.get("cursor");
    return cursor === "B" ? json({ data: [{ id: "b" }], next: "A" }) : cursor === "A" ? json({ data: [{ id: "c" }], next: "B" }) : json({ data: [{ id: "a" }], next: "B" });
  };
  const list = op({ path: "/v1/cycle", fields: [{ wire: "cursor", in: "query" }], page: { items: ["data"], step: { kind: "cursor", param: { in: "query", name: "cursor" }, next: ["next"] } } });
  const mark = server.requests.length;
  const seen: string[] = [];
  const walk = async (): Promise<void> => {
    for await (const item of new Client({ apiKey: "k" }).list<{ id: string }>(list)) {
      seen.push(item.id);
      if (seen.length >= 20) return;
    }
  };
  await assert.rejects(walk(), (error: unknown) => error instanceof ResponseDecodeError && error.kind === "decode" && error.message === "pagination made no progress: repeated request");
  assert.deepEqual(seen, ["a", "b", "c"]);
  assert.deepEqual(since(mark).map((request) => request.url), ["/v1/cycle", "/v1/cycle?cursor=B", "/v1/cycle?cursor=A"]);
});

test("lists: a page that repeats the previous page's items fails closed as a decode error, for cursor, page and offset lists", async () => {
  let n = 0;
  routes = (request) => {
    if (!request.url.startsWith("/v1/replay")) return undefined;
    n += 1;
    // A fresh cursor on every page, so only the repeated items show the server made no progress.
    return json({ data: [{ id: "same" }], next_cursor: `c${n}` });
  };
  const steps = [
    { kind: "cursor", param: { in: "query", name: "cursor" }, next: ["next_cursor"] },
    { kind: "page", param: { in: "query", name: "page" }, start: 1 },
    { kind: "offset", param: { in: "query", name: "offset" } },
  ] as const;
  for (const step of steps) {
    const list = op({ path: "/v1/replay", fields: [{ wire: step.param.name, in: "query" }], page: { items: ["data"], step } });
    const mark = server.requests.length;
    await assert.rejects(new Client({ apiKey: "k" }).list<{ id: string }>(list).toArray({ limit: 100 }), (error: unknown) => error instanceof ResponseDecodeError && error.kind === "decode" && error.message === "pagination made no progress: repeated page");
    assert.equal(since(mark).length, 2, step.kind);
  }
  // Two pages with different items walk on.
  routes = (request) => (request.url.startsWith("/v1/replay") ? json({ data: [{ id: request.url }], next_cursor: request.url.includes("cursor=c") ? null : "c1" }) : undefined);
  const cursor = op({ path: "/v1/replay", fields: [{ wire: "cursor", in: "query" }], page: { items: ["data"], step: steps[0] } });
  assert.equal((await new Client({ apiKey: "k" }).list<{ id: string }>(cursor).toArray({ limit: 100 })).length, 2);
});

test("lists: a cursor list whose next value is a link follows it with the link's whole query; another path ends the list", async () => {
  routes = (request) => {
    if (request.url.startsWith("/v1/linked?") && request.url.includes("cursor=B")) return json({ data: [{ id: "second" }], next: null });
    if (request.url.startsWith("/v1/linked")) return json({ data: [{ id: "first" }], next: "linked?cursor=B&snapshot=xyz&limit=1" });
    if (request.url.startsWith("/v1/away")) return json({ data: [{ id: "away" }], next: "/v1/elsewhere?cursor=B" });
    return undefined;
  };
  const loose = (path: string) => op({ path, fields: [{ wire: "cursor", in: "query" }, { wire: "limit", in: "query" }], page: { items: ["data"], step: { kind: "cursor", param: { in: "query", name: "cursor" }, next: [] } } });
  const warnings: string[] = [];
  const client = new Client({ apiKey: "k", logger: { ...silent, warn: (line) => warnings.push(line) } });
  let mark = server.requests.length;
  const items = await client.list<{ id: string }>(loose("/v1/linked"), { params: { limit: 2 } }).toArray({ limit: 100 });
  assert.deepEqual(items.map((item) => item.id), ["first", "second"]);
  assert.deepEqual(since(mark).map((request) => request.url), ["/v1/linked?limit=2", "/v1/linked?cursor=B&snapshot=xyz&limit=1"]);
  mark = server.requests.length;
  assert.deepEqual((await client.list<{ id: string }>(loose("/v1/away")).toArray({ limit: 100 })).map((item) => item.id), ["away"]);
  assert.equal(since(mark).length, 1);
  assert.equal(warnings.some((line) => line.includes("another path")), true);
});

test("the body request option sends the whole body as given: an explicit {} or JSON null, distinct from an omitted body", async () => {
  routes = (request) => (request.url === "/v1/items" ? json({ ok: true }) : undefined);
  const optional = { ...create, retry: "never" } as const satisfies OperationDescriptor;
  const client = new Client({ apiKey: "k" });
  const mark = server.requests.length;
  await client.call(optional);
  await client.call(optional, {}, { body: {} });
  await client.call(optional, {}, { body: JSON_NULL });
  await client.call(optional, { params: { note: "a" } });
  // The option replaces the fields: it is the whole body.
  await client.call(optional, { params: { note: "a" } }, { body: JSON_NULL });
  assert.deepEqual(since(mark).map((request) => [request.body, request.headers["content-type"]]), [
    ["", undefined], ["{}", "application/json"], ["null", "application/json"], ['{"note":"a"}', "application/json"], ["null", "application/json"],
  ]);
});

test("the request() escape hatch sends JSON null as the body or through the body option, and no body when none is given", async () => {
  routes = (request) => (request.url === "/v1/items" ? json({ ok: true }) : undefined);
  const client = new Client({ apiKey: "k" });
  const mark = server.requests.length;
  await client.request("POST", "/v1/items", { body: JSON_NULL });
  await client.request("POST", "/v1/items", {}, { body: JSON_NULL });
  await client.request("POST", "/v1/items", { body: null });
  await client.request("POST", "/v1/items", { body: { note: "a" } });
  await client.request("POST", "/v1/items");
  assert.deepEqual(since(mark).map((request) => [request.body, request.headers["content-type"]]), [
    ["null", "application/json"], ["null", "application/json"], ["null", "application/json"], ['{"note":"a"}', "application/json"], ["", undefined],
  ]);
});

test("a GraphQL operation sends its document with the body fields as variables and answers data[field]", async () => {
  const query = op({ id: "issues.issue", key: "POST /graphql#issue", method: "post", path: "/graphql", body: { encoding: "json", contentType: "application/json" }, graphql: { document: "query issue($id: String!) { issue(id: $id) { id } }", field: "issue" } });
  routes = (request) => (request.url === "/graphql" ? json({ data: { issue: { id: "i_1" } } }) : undefined);
  const mark = server.requests.length;
  const answer = await new Client({ apiKey: "k" }).call(query, { body: { id: "i_1" } });
  assert.deepEqual(answer, { id: "i_1" });
  const [sent] = since(mark);
  assert.deepEqual(JSON.parse(sent!.body), { query: "query issue($id: String!) { issue(id: $id) { id } }", variables: { id: "i_1" } });
  routes = (request) => (request.url === "/graphql" ? json({ data: null, errors: [{ message: "Entity not found" }] }) : undefined);
  await assert.rejects(new Client({ apiKey: "k" }).call(query, { body: { id: "nope" } }), (error: unknown) => error instanceof ApiError && error.message.includes("Entity not found"));
});

test("a basic scheme on the main variable takes apiKey: user:pass as given, a bare value as the user name", async () => {
  const basic = { ...CONSTANTS, authSchemes: [{ id: "basic", placement: "basic" as const, env: "HARBOR_API_KEY" }], defaultAuth: [["basic"]], authRequired: true };
  routes = (request) => (request.url === "/v1/items/b" ? json({ ok: true }) : undefined);
  const mark = server.requests.length;
  await new Client({ apiKey: "user:pass" }, basic).call(get, { path: ["b"] });
  await new Client({ apiKey: "tok" }, basic).call(get, { path: ["b"] });
  await new Client({ username: "tok", password: "" }, basic).call(get, { path: ["b"] });
  const [first, second, third] = since(mark);
  assert.equal(first!.headers.authorization, `Basic ${Buffer.from("user:pass").toString("base64")}`);
  assert.equal(second!.headers.authorization, `Basic ${Buffer.from("tok:").toString("base64")}`);
  assert.equal(third!.headers.authorization, `Basic ${Buffer.from("tok:").toString("base64")}`);
});

test("a 2xx with the declared success field false is a LogicalError; true returns the body (S5)", async () => {
  const send = op({ path: "/v1/chat.post", logicalError: "ok" });
  routes = (request) => (request.url === "/v1/chat.post" ? json({ ok: request.headers["x-fail"] !== "1", ...(request.headers["x-fail"] === "1" ? { error: "channel_not_found" } : {}) }, { "x-request-id": "req_l" }) : undefined);
  const client = new Client({ apiKey: "k" });
  assert.deepEqual(await client.call(send), { ok: true });
  await assert.rejects(client.call(send, {}, { headers: { "x-fail": "1" } }), (error: unknown) =>
    error instanceof LogicalError && error.kind === "api" && error.code === "channel_not_found" && error.status === 200 && error.requestId === "req_l");
  // Without the descriptor field the same body is a value.
  routes = () => json({ ok: false });
  assert.deepEqual(await client.call(op({ path: "/v1/plain" })), { ok: false });
});
