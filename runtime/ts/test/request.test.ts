import assert from "node:assert/strict";
import { test } from "node:test";
import type { OperationDescriptor } from "../src/descriptor.ts";
import { ValidationError } from "../src/errors.ts";
import { acceptOf, commaItems, encodeBody, encodeQuery, fillPath, pathSegment, queryPairs, simpleValue, splitInput } from "../src/request.ts";

const search = {
  id: "search.list", key: "GET /v1/search", method: "get", path: "/v1/search/{scope}", retry: "safe", response: { kind: "json" },
  fields: [
    { wire: "scope", in: "path" },
    { wire: "tags", in: "query" },
    { wire: "ids", in: "query", explode: false },
    { wire: "filter", in: "query", style: "deepObject" },
    { wire: "X-Trace", in: "header" },
    { wire: "session", in: "cookie" },
  ],
} as const satisfies OperationDescriptor;

test("path: each value is one encoded segment; empty, dot and dot-dot (plain or encoded) are refused", () => {
  assert.equal(fillPath("/v1/files/{name}/content", { name: "a/b c?d#é" }), "/v1/files/a%2Fb%20c%3Fd%23%C3%A9/content");
  assert.equal(pathSegment("../admin", "id"), "..%2Fadmin");
  for (const value of ["", ".", "..", "%2e%2e", "%2E.", "%2e", undefined, null]) assert.throws(() => pathSegment(value, "id"), ValidationError, String(value));
});

test("query wire: a form array with explode false keeps its delimiting commas literal, a comma inside an item encoded", () => {
  const items = commaItems(["a b", "c,d"], "form", false)!;
  assert.deepEqual(items, ["a b", "c,d"]);
  assert.equal(encodeQuery([["q", "a b,c,d"], ["x", "1,2"]], { q: items }), "q=a+b,c%2Cd&x=1%2C2");
  assert.equal(encodeQuery([["f", "s,o"]], { f: commaItems({ s: "o" }, "form", false)! }), "f=s,o");
  // A value replaced after the split (a default or dispatch query of the same name) is not the joined one: encoded whole.
  assert.equal(encodeQuery([["q", "a,b"]], { q: ["a", "c"] }), "q=a%2Cb");
  assert.equal(commaItems(["a"], "form", true), undefined);
  assert.equal(commaItems(["a"], "pipeDelimited", false), undefined);
  assert.equal(encodeQuery([["n", "x y!'()~*"]]), new URLSearchParams([["n", "x y!'()~*"]]).toString());
});

test("query: styles, explode, 0 and false sent, undefined and null not, empty array nothing", () => {
  assert.deepEqual(queryPairs("t", ["a", "b"]), [["t", "a"], ["t", "b"]]);
  assert.deepEqual(queryPairs("t", ["a", "b"], "form", false), [["t", "a,b"]]);
  assert.deepEqual(queryPairs("t", ["a", "b"], "spaceDelimited", false), [["t", "a b"]]);
  assert.deepEqual(queryPairs("t", ["a", "b"], "pipeDelimited", false), [["t", "a|b"]]);
  assert.deepEqual(queryPairs("f", { s: "o", n: 1 }, "deepObject"), [["f[s]", "o"], ["f[n]", "1"]]);
  assert.deepEqual(queryPairs("f", { s: "o" }, "form", true), [["s", "o"]]);
  assert.deepEqual(queryPairs("f", { s: "o", t: "c" }, "form", false), [["f", "s,o,t,c"]]);
  assert.deepEqual([...queryPairs("n", 0), ...queryPairs("b", false), ...queryPairs("u", undefined), ...queryPairs("x", null), ...queryPairs("e", [])], [["n", "0"], ["b", "false"]]);
  assert.deepEqual(queryPairs("x", null, "form", true, true), [["x", ""]]);
  assert.equal(simpleValue(["a", "b"]), "a,b");
});

test("split: params go to their fields; a param no field names goes to the body, or to the query without a body", () => {
  const split = splitInput(search, ["s 1"], { tags: ["a"], ids: [1, 2], filter: { s: "o" }, "X-Trace": "t", session: "c", extra: "q" }, undefined);
  assert.deepEqual(split.pathValues, { scope: "s 1" });
  assert.deepEqual(split.query, [["tags", "a"], ["ids", "1,2"], ["filter[s]", "o"], ["extra", "q"]]);
  assert.deepEqual(split.headers, { "x-trace": "t" });
  assert.deepEqual(split.cookies, [["session", "c"]]);
  const create = { ...search, method: "post", body: { encoding: "json", contentType: "application/json" } } as const satisfies OperationDescriptor;
  const withBody = splitInput(create, ["s"], { tags: ["a"], name: "n", count: 0 }, { pinned: false });
  assert.deepEqual(withBody.body, { name: "n", count: 0, pinned: false });
});

test("body: each encoding, and a value the encoding cannot carry is refused", async () => {
  const op = (encoding: "json" | "form" | "text" | "bytes", contentType: string): OperationDescriptor => ({ ...search, method: "post", body: { encoding, contentType } });
  assert.deepEqual(encodeBody(op("json", "application/json"), { a: null }, () => "b"), { body: '{"a":null}', contentType: "application/json", replayable: true });
  assert.equal(encodeBody(op("form", "application/x-www-form-urlencoded"), { a: "x y", n: { c: 1 }, t: ["p", "q"] }, () => "b")?.body, "a=x+y&n%5Bc%5D=1&t=p&t=q");
  assert.equal(encodeBody(op("text", "text/plain"), "hi", () => "b")?.body, "hi");
  const stream = encodeBody(op("bytes", "application/octet-stream"), new ReadableStream<Uint8Array>(), () => "b");
  assert.equal(stream?.replayable, false);
  assert.throws(() => encodeBody(op("form", "application/x-www-form-urlencoded"), "nope", () => "b"), ValidationError);
  assert.throws(() => encodeBody(op("bytes", "application/octet-stream"), { a: 1 }, () => "b"), ValidationError);
  assert.equal(encodeBody(op("json", "application/json"), undefined, () => "b"), undefined);
});

test("accept: the declared vendor type, else by response kind, event-stream when streaming", () => {
  assert.equal(acceptOf(search, false), "application/json");
  assert.equal(acceptOf({ ...search, accept: "application/vnd.x+json" }, false), "application/vnd.x+json");
  assert.equal(acceptOf({ ...search, response: { kind: "bytes" } }, false), "application/octet-stream");
  assert.equal(acceptOf(search, true), "text/event-stream");
});
