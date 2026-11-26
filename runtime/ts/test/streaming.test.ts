import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BaseClient } from "../src/client.ts";
import { CONSTANTS } from "../src/constants.ts";
import type { ClientOptions, OperationDescriptor } from "../src/descriptor.ts";
import { ApiConnectionError, StreamError } from "../src/errors.ts";
import { SseDecoder, type Stream } from "../src/streaming.ts";
import { type ScriptedResponse, type ScriptedServer, startScriptedServer, type RecordedRequest } from "../src/testing.ts";

// Streams over a real socket: the dialect, tee, close, toReadableStream, the dual-mode flag and one reconnect.

let server: ScriptedServer;
let routes: (request: RecordedRequest) => ScriptedResponse = () => ({ status: 500 });
before(async () => {
  server = await startScriptedServer((request) => routes(request));
});
after(async () => server.close());

class Client extends BaseClient {
  constructor(options: ClientOptions = {}) {
    super({ baseUrl: server.url, apiKey: "k", sleep: async () => undefined, ...options }, CONSTANTS);
  }
}
const sse = { "content-type": "text/event-stream" };
const events = { id: "events.list", key: "GET /v1/events", method: "get", path: "/v1/events", fields: [], response: { kind: "sse" }, retry: "safe" } as const satisfies OperationDescriptor;
const dual = { id: "completions.create", key: "POST /v1/completions", method: "post", path: "/v1/completions", fields: [], body: { encoding: "json", contentType: "application/json" }, response: { kind: "jsonOrSse", flag: { in: "body", name: "stream" } }, retry: "never" } as const satisfies OperationDescriptor;

async function all<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of stream) out.push(item);
  return out;
}

test("the SSE parser joins multi-line data, keeps ids and drops a cut-off event", () => {
  const decoder = new SseDecoder();
  assert.deepEqual(decoder.push("id: 1\nevent: tick\ndata: a\r\ndata: b\n\n: comment\n\ndata: cut"), [{ event: "tick", data: "a\nb", id: "1" }]);
  assert.deepEqual(decoder.push(""), []);
});

test("dialect: ping dropped, [DONE] ends, text data stays text, an error event raises with its code", async () => {
  routes = () => ({ status: 200, headers: sse, body: 'data: {"v":1}\n\nevent: ping\ndata: {}\n\ndata: plain\n\ndata: [DONE]\n\ndata: {"v":9}\n\n' });
  assert.deepEqual(await all(await new Client().stream(events)), [{ v: 1 }, "plain"]);
  routes = () => ({ status: 200, headers: sse, body: 'data: {"v":1}\n\nevent: error\ndata: {"error":{"type":"overloaded","message":"try later"}}\n\n' });
  await assert.rejects(all(await new Client().stream(events)), (error: unknown) => error instanceof StreamError && error.code === "overloaded" && /try later/.test(error.message));
});

test("tee gives both readers every event; close and an early break stop the stream; toReadableStream is JSON lines", async () => {
  routes = () => ({ status: 200, headers: sse, chunks: [{ text: 'data: {"v":1}\n\n' }, { text: 'data: {"v":2}\n\n', delayMs: 20 }] });
  const [left, right] = (await new Client().stream<{ v: number }>(events)).tee();
  const [a, b] = await Promise.all([all(left), all(right)]);
  assert.deepEqual(a, [{ v: 1 }, { v: 2 }]);
  assert.deepEqual(b, a);
  routes = () => ({ status: 200, headers: sse, chunks: [{ text: 'data: {"v":1}\n\n' }, { text: 'data: {"v":2}\n\n', delayMs: 5000 }] });
  const started = Date.now();
  for await (const event of await new Client().stream<{ v: number }>(events)) {
    assert.deepEqual(event, { v: 1 });
    break;
  }
  assert.ok(Date.now() - started < 3000);
  routes = () => ({ status: 200, headers: sse, body: 'data: {"v":1}\n\ndata: {"v":2}\n\n' });
  const text = await new Response((await new Client().stream(events)).toReadableStream()).text();
  assert.equal(text, '{"v":1}\n{"v":2}\n');
  const stream: Stream<unknown> = await new Client().stream(events);
  await stream.close();
  assert.deepEqual(await all(stream), []);
});

test("dual mode: the body flag decides the Accept header and the decode", async () => {
  routes = (request) => (request.headers.accept === "text/event-stream" ? { status: 200, headers: sse, body: 'data: {"d":"hi"}\n\ndata: [DONE]\n\n' } : { status: 200, headers: { "content-type": "application/json" }, body: '{"text":"hi"}' });
  const client = new Client();
  assert.deepEqual(await client.callOrStream(dual, { body: { stream: false } }), { text: "hi" });
  assert.deepEqual(await all(await client.callOrStream<unknown, unknown>(dual, { body: { stream: true } }) as Stream<unknown>), [{ d: "hi" }]);
  // A generated method passes the body fields in params and a required body as {}: the flag is read where the body is built from.
  assert.deepEqual(await all(await client.callOrStream<unknown, unknown>(dual, { params: { stream: true }, body: {} }) as Stream<unknown>), [{ d: "hi" }]);
  assert.deepEqual(await client.callOrStream(dual, { params: { stream: true }, body: { stream: false } }), { text: "hi" });
  const mark = server.requests.length;
  assert.deepEqual(await all(await client.stream(dual, { body: {} })), [{ d: "hi" }]);
  assert.equal(server.requests[mark]!.body, '{"stream":true}');
});

test("a safe stream that drops after an event with an id reconnects once with Last-Event-ID; an unsafe one raises", async () => {
  const mark = server.requests.length;
  routes = (request) => (request.headers["last-event-id"] === "1"
    ? { status: 200, headers: sse, body: 'id: 2\ndata: {"v":2}\n\n' }
    : { status: 200, headers: sse, chunks: [{ text: 'id: 1\ndata: {"v":1}\n\nid: 2\ndata: {"v' }], resetAfterChunks: true });
  assert.deepEqual(await all(await new Client().stream(events)), [{ v: 1 }, { v: 2 }]);
  assert.equal(server.requests.length - mark, 2);
  const unsafe = { ...events, id: "logs.create", method: "post", retry: "never" } as const satisfies OperationDescriptor;
  await assert.rejects(all(await new Client().stream(unsafe)), ApiConnectionError);
});
