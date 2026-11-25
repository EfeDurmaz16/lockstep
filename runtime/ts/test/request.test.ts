import assert from "node:assert/strict";
import { test } from "node:test";
import { appendQuery, joinUrl, mergeQuery, prepareRequest, refuseDotSegments, urlPath } from "../src/request.ts";

const query = (value: object | undefined): string => {
  const url = new URL("https://h/p");
  appendQuery(url, value);
  return url.search;
};

test("query: undefined and null are omitted, 0 and false are sent", () => {
  assert.equal(query({ a: undefined, b: null, c: 0, d: false, e: "" }), "?c=0&d=false&e=");
});

test("query: an array is one key per item (form, explode) and skips missing items", () => {
  assert.equal(query({ tag: ["a", "b", null, undefined, 3] }), "?tag=a&tag=b&tag=3");
});

test("query: values are percent-encoded and a repeated scalar replaces", () => {
  const url = new URL("https://h/p?x=1");
  appendQuery(url, { x: "2", q: "a b&c=d" });
  assert.equal(url.search, "?x=2&q=a+b%26c%3Dd");
  assert.equal(query(undefined), "");
});

test("query merge: client default, then operation, then request; later wins", () => {
  assert.deepEqual(mergeQuery({ a: 1, b: 1 }, { b: 2, c: 2 }, { c: 3 }), { a: 1, b: 2, c: 3 });
  const operation = { b: 2 };
  assert.equal(mergeQuery(undefined, operation, undefined), operation);
});

test("path: each value fills one segment; empty values and dot segments are refused", () => {
  assert.equal(urlPath`/v1/orders/${"a/b?c"}/items`, "/v1/orders/a%2Fb%3Fc/items");
  assert.throws(() => urlPath`/v1/orders/${""}`, TypeError);
  for (const path of ["/v1/orders/..", "/v1/./x", "/v1/%2E%2e/x", "/v1/%2e"]) assert.throws(() => refuseDotSegments(path), TypeError, path);
  refuseDotSegments("/v1/orders/..a?next=..");
});

test("join: one slash between base and path", () => {
  assert.equal(joinUrl("http://h/api/", "/v1").toString(), "http://h/api/v1");
  assert.equal(joinUrl("http://h/api", "v1").toString(), "http://h/api/v1");
});

test("prepare: headers are lower case, caller undefined drops a default, multipart drops content-type", () => {
  const prepared = prepareRequest({ baseUrl: "http://h", headers: { "X-Default": "1", "X-Gone": "2" } }, {
    method: "POST", path: "/v1/things", body: { a: 1 }, query: { q: 1 }, extraHeaders: { "Content-Type": "application/merge-patch+json" },
    extraCookies: { session: "s 1" }, opts: { headers: { "x-gone": undefined } }, bodyEncoding: "",
  });
  assert.equal(prepared.url.toString(), "http://h/v1/things?q=1");
  assert.equal(prepared.headers["content-type"], "application/merge-patch+json");
  assert.equal(prepared.headers["x-default"], "1");
  assert.equal(prepared.headers["x-gone"], undefined);
  assert.equal(prepared.headers.cookie, "session=s%201");
  assert.deepEqual([...prepared.dropped], ["x-gone"]);
  const multipart = prepareRequest({ baseUrl: "http://h" }, { method: "POST", path: "/up", body: { name: "n" }, bodyEncoding: "multipart" });
  assert.equal(multipart.headers["content-type"], undefined);
  assert.ok(multipart.formBody instanceof FormData);
  const form = prepareRequest({ baseUrl: "http://h" }, { method: "POST", path: "/f", body: { a: { b: [1, 2] } }, bodyEncoding: "form" });
  assert.equal(form.formBody, "a%5Bb%5D=1&a%5Bb%5D=2");
  const get = prepareRequest({ baseUrl: "http://h" }, { method: "GET", path: "/g", body: { ignored: true }, bodyEncoding: "" });
  assert.equal(get.payload, undefined);
});
