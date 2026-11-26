// compareVector over real wire: each case sends real requests to the recording server with fetch, takes the
// recorded window as the call's wire, and checks what compareVector says about it. No HTTP is mocked.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadContract } from "../src/emit/contract.js";
import { compareVector, subsetMatch, unsupportedFields } from "../src/vectors/compare.js";
import type { Vector, VectorExpect } from "../src/vectors/types.js";
import { startRecordingServer, type CallResult, type Outcome, type RecordingServer, type Script } from "../src/wirekit/index.js";

const contract = loadContract(".");
let server: RecordingServer;
let seq = 0;

beforeAll(async () => {
  server = await startRecordingServer();
});
afterAll(async () => {
  await server?.close();
});

const vector = { id: "retry/compare-case", area: "retry", title: "t", spec: "seed", opKey: "GET /v1/items", call: {}, script: { steps: [] }, expect: {} } as Vector;

/** Sends the requests for real, then returns the recorded window as a CallResult with the given outcome. */
async function wire(script: Script, requests: Array<{ path: string; init?: RequestInit }>, outcome: Outcome, ms = 5): Promise<CallResult> {
  server.load(script);
  const callId = `c-${String(++seq).padStart(4, "0")}`;
  server.openWindow(callId);
  for (const request of requests) await (await fetch(`${server.url}${request.path}`, request.init)).arrayBuffer();
  return { callId, outcome, wire: await server.closeWindow(), ms };
}

const ok: Script = { steps: [{ match: {}, respond: [{ status: 200, body: { json: { ok: true } } }] }] };
const value = (data: unknown): Outcome => ({ kind: "value", value: data });

function diffs(expect: VectorExpect, result: CallResult, target: "ts" | "python" | "python-async" | "go" = "ts"): string[] {
  return compareVector(vector, expect, result, { target, contract });
}

describe("compareVector", () => {
  it("passes a matching window and names each difference otherwise", async () => {
    const result = await wire(ok, [
      { path: "/v1/items?limit=2&tag=a&tag=b", init: { headers: { authorization: "Bearer k1", "x-team": "core" } } },
      { path: "/v1/items?cursor=c2&limit=2", init: { headers: { authorization: "Bearer k1" } } },
    ], value({ id: "it_1", name: "First", extra: 1 }));
    expect(diffs({
      attempts: 2,
      requests: [
        { method: "GET", path: "/v1/items", query: { limit: "2", tag: ["b", "a"], cursor: null }, headers: { authorization: "/^Bearer /", "x-team": "core", "x-missing": null } },
        { query: { cursor: "c2" } },
      ],
      result: { value: { id: "it_1" } },
      sameHeaderAcrossAttempts: { name: "authorization", pattern: "^Bearer k1$" },
    }, result)).toEqual([]);
    expect(diffs({
      attempts: 3,
      requests: [{ path: "/v1/other", query: { cursor: "c1" }, headers: { authorization: "Bearer k2", "x-team": null } }],
      result: { value: { id: "it_2" } },
    }, result)).toEqual([
      "attempts: expected 3, got 2",
      "request 0 path: expected /v1/other, got /v1/items",
      'request 0 query cursor: expected "c1", got nothing',
      'request 0 header authorization: expected "Bearer k2", got "Bearer k1"',
      'request 0 header x-team must be absent, got "core"',
      'value: expected {"id":"it_2"} within {"id":"it_1","name":"First","extra":1}',
    ]);
  });

  it("compares JSON, text, form and multipart bodies off the socket", async () => {
    const form = new FormData();
    form.append("purpose", "avatar");
    form.append("file", new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/png" }), "a.png");
    const result = await wire(ok, [
      { path: "/json", init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a: 1, b: [true] }) } },
      { path: "/text", init: { method: "POST", body: "plain words" } },
      { path: "/form", init: { method: "POST", body: new URLSearchParams({ name: "x", "tags[0]": "a" }) } },
      { path: "/multi", init: { method: "POST", body: form } },
      { path: "/empty", init: { method: "DELETE" } },
    ], value(null));
    const good: VectorExpect = {
      requests: [
        { body: { json: { a: 1, b: [true] } } },
        { body: { text: "plain words" } },
        { body: { form: { name: "x", "tags[0]": "a" } } },
        { body: { multipart: [{ name: "purpose", text: "avatar" }, { name: "file", filename: "a.png", contentType: "image/png", bytes: 4 }] } },
        { body: { empty: true } },
      ],
    };
    expect(diffs(good, result)).toEqual([]);
    const bad = diffs({
      requests: [
        { body: { json: { a: 2 } } },
        { body: { empty: true } },
        { body: { form: { name: "y" } } },
        { body: { multipart: [{ name: "purpose" }, { name: "file", bytes: 9 }] } },
      ],
    }, result);
    expect(bad).toEqual([
      'request 0 body: expected {"a":2}, got {"a":1,"b":[true]}',
      "request 1 body must be empty, got 11 bytes",
      'request 2 form field name: expected "y", got "x"',
      "request 3 multipart part 1 bytes: expected 9, got 4",
    ]);
  });

  it("maps an error to its kind by the contract's class names, and Go's single APIError by status", async () => {
    const notFound: Script = { steps: [{ match: {}, respond: [{ status: 404, headers: { "x-request-id": "req_1" } }] }] };
    const sdkError = (className: string, extra: Record<string, unknown> = {}): Outcome => ({
      kind: "error",
      error: { className, isSdkError: true, message: "404 no such item", status: 404, requestId: "req_1", ...extra },
    });
    const expectError: VectorExpect = { attempts: 1, error: { kind: "not-found", status: 404, requestId: "req_1", messageExcludes: ["vk_test"] } };
    expect(diffs(expectError, await wire(notFound, [{ path: "/v1/items/x" }], sdkError("NotFoundError")))).toEqual([]);
    expect(diffs(expectError, await wire(notFound, [{ path: "/v1/items/x" }], sdkError("*seed.APIError")), "go")).toEqual([]);
    expect(diffs(expectError, await wire(notFound, [{ path: "/v1/items/x" }], sdkError("ApiError", { message: "404 token vk_test" })))).toEqual([
      "error kind not-found: expected NotFoundError, got ApiError (status 404)",
      'error message must not include "vk_test"',
    ]);
    // A Go kit names its error type and says the kind through KindOf; the contract's predicate reads that kind.
    expect(diffs(expectError, await wire(notFound, [{ path: "/v1/items/x" }], sdkError("NotFound", { kind: "not-found" })), "go")).toEqual([]);
    expect(diffs({ error: { kind: "timeout" } }, await wire(notFound, [{ path: "/v1/items/x" }], sdkError("APIError", { status: undefined, kind: "connection" })), "go")).toEqual([
      "error kind timeout: expected IsTimeout, got APIError",
    ]);
    const host: Outcome = { kind: "error", error: { className: "HostError", isSdkError: false, message: "binding gone" } };
    expect(diffs(expectError, await wire(notFound, [{ path: "/v1/items/x" }], host))).toEqual(["the host failed before the SDK answered: HostError: binding gone"]);
  });

  it("checks items, pages, chunks, bytes, timing, a header kept across attempts and the second origin", async () => {
    const result = await wire(ok, [
      { path: "/p", init: { headers: { "idempotency-key": "k-1" } } },
      { path: "/p", init: { headers: { "idempotency-key": "k-2" } } },
    ], { kind: "value", value: { base64: "AQID" }, items: [{ id: "a", n: 1 }, { id: "b" }], chunks: ["x"] }, 900);
    expect(diffs({ result: { items: [{ id: "a" }, { id: "b" }], itemCount: 2, pages: 2, chunkCount: 1, bytesBase64: "AQID" }, timing: { minMs: 100, maxMs: 2_000 } }, result)).toEqual([]);
    expect(diffs({ result: { itemCount: 3, pages: 1, bytesBase64: "AAAA" }, timing: { maxMs: 500 }, sameHeaderAcrossAttempts: { name: "idempotency-key" }, secondOriginRequests: 1 }, result)).toEqual([
      "item count: expected 3, got 2",
      "pages: expected 1, got 2",
      'bytes: expected base64 "AAAA", got "AQID"',
      "timing: the call took 900 ms, expected at most 500",
      'header idempotency-key differs across attempts: ["k-1","k-2"]',
      "second origin: expected 1 requests, got 0",
    ]);
  });

  it("matches a subset: extra keys pass, a missing key or a different array length fails", () => {
    expect(subsetMatch({ a: { b: 1 } }, { a: { b: 1, c: 2 }, d: 3 })).toBe(true);
    expect(subsetMatch({ a: [{ b: 1 }] }, { a: [{ b: 1, c: 2 }] })).toBe(true);
    expect(subsetMatch({ a: [{ b: 1 }] }, { a: [{ b: 1 }, { b: 2 }] })).toBe(false);
    expect(subsetMatch({ a: null }, {})).toBe(false);
  });

  it("names every vector field the runner cannot act on, so it is failed rather than judged on the rest", () => {
    expect(unsupportedFields(vector, { attempts: 1, result: { value: {} }, error: { kind: "not-found", status: 404 } })).toEqual([]);
    const proposed = {
      ...vector,
      call: { mode: "call", then: [{}, { via: "alias" }], options: { headers: { "x-a": "1", "x-b": null }, query: { a: "1" } } },
      client: { derive: { maxRetries: 0 } },
    } as unknown as Vector;
    const expectation = { result: { requestId: "req_1" }, error: { kind: "missing-credential", at: "construct" } } as unknown as VectorExpect;
    // Each of these the runner now forwards or checks; a field it does not know is still named.
    expect(unsupportedFields(proposed, expectation)).toEqual([]);
    const unknown = { ...vector, call: { mode: "call", retryStorm: true, then: [{ via: "alias", wait: 1 }], options: { headers: { "x-n": 1 } } } } as unknown as Vector;
    expect(unsupportedFields(unknown, { result: { trailers: {} } } as unknown as VectorExpect)).toEqual([
      "call.retryStorm", "call.then.wait", "call.options.headers.x-n (1)", "expect.result.trailers",
    ]);
  });

  it("checks the request id on a result, the ids of concurrent copies as a set, the warnings and where an error was raised", async () => {
    const result = await wire(ok, [{ path: "/a" }, { path: "/b" }], { kind: "value", value: {}, requestId: "req_1", requestIds: ["req_b", "req_a"], warnings: ["[V] items.list is deprecated (sunset: 2033)"] });
    const pass = { result: { requestId: "req_1", requestIds: ["req_a", "req_b"], warnings: { count: 1, includes: ["deprecat", "2033"] } } } as unknown as VectorExpect;
    expect(diffs(pass, result)).toEqual([]);
    const fail = { result: { requestId: "req_2", requestIds: ["req_a", "req_a"], warnings: { count: 2, includes: ["gadgets"] } } } as unknown as VectorExpect;
    expect(diffs(fail, result)).toEqual([
      'request id: expected "req_2", got "req_1"',
      'request ids: expected ["req_a","req_a"], got ["req_b","req_a"]',
      'warnings: expected 2, got 1 ["[V] items.list is deprecated (sunset: 2033)"]',
      'warnings: none includes "gadgets": ["[V] items.list is deprecated (sunset: 2033)"]',
    ]);
    const missing: Outcome = { kind: "error", error: { className: "MissingCredentialError", isSdkError: true, message: "pass apiKey" } };
    const atConstruct = { error: { kind: "missing-credential", at: "construct" } } as unknown as VectorExpect;
    expect(diffs(atConstruct, await wire(ok, [], missing))).toEqual(['error raised at: expected "construct", got "call"']);
    expect(diffs(atConstruct, await wire(ok, [], { ...missing, error: { ...missing.error, at: "construct" } }))).toEqual([]);
  });

  it("reads a header pattern with RegExp flags", async () => {
    const call = await wire(ok, [{ path: "/v1/items", init: { headers: { "user-agent": "Vopts/1.2.3" } } }], { kind: "value", value: {} });
    expect(compareVector(vector, { requests: [{ headers: { "user-agent": "/vopts.*1\\.2\\.3/i" } }] }, call, { target: "ts", contract })).toEqual([]);
    expect(compareVector(vector, { requests: [{ headers: { "user-agent": "/vopts.*1\\.2\\.3/" } }] }, call, { target: "ts", contract })).toHaveLength(1);
  });
});
