import assert from "node:assert/strict";
import { test } from "node:test";
import type { DescriptorPage } from "../src/descriptor.ts";
import { RedirectRefusedError, ValidationError } from "../src/errors.ts";
import { decodePageToken, encodePageToken, itemsOf, linkNext, looseCursor, nextStep, pathValue, type PageRequest } from "../src/pagination.ts";

const url = new URL("https://api.test/v1/items");
const step = (kind: DescriptorPage, body: unknown, request: PageRequest = { params: {}, body: undefined }, headers = new Headers()) => {
  const items = itemsOf(body, kind.kind === "linkHeader" ? [] : ["data"]);
  return nextStep({ step: kind, request, url, body, headers, items, warn: () => undefined });
};
const slot = { in: "query", name: "p" } as const;

test("paths: an array before the end is read at its last element; items must be an array", () => {
  assert.equal(pathValue({ data: [{ id: "a" }, { id: "b" }] }, ["data", "id"]), "b");
  assert.deepEqual(itemsOf([1], []), [1]);
  assert.equal(itemsOf({ data: {} }, ["data"]), undefined);
  assert.equal(looseCursor({ meta: { pagination: { next: "c" } } }), "c");
});

test("cursor: stops on null, empty, absent or a has_more that is not true", () => {
  const cursor = { kind: "cursor", param: slot, next: ["next"] } as const;
  assert.deepEqual(step(cursor, { data: [1], next: "c2" }), { done: false, edit: { kind: "set", slot, value: "c2" } });
  for (const next of [null, "", undefined]) assert.equal(step(cursor, { data: [1], next }).done, true);
  assert.equal(step({ ...cursor, done: ["has_more"] }, { data: [1], next: "c", has_more: false }).done, true);
  assert.equal(step({ ...cursor, done: ["is_last"] }, { data: [1], next: "c", is_last: true }).done, true);
});

test("cursor with no named field: the body's cursor first, else the Link header's next on this origin", () => {
  // GitHub's after, cursor and since lists name a cursor input and no response field; their next page is in Link.
  const loose = { kind: "cursor", param: slot, next: [] } as const;
  const link = (value: string) => new Headers({ link: value });
  const array = [{ id: 1 }];
  const follow = nextStep({ step: loose, request: { params: {}, body: undefined }, url, body: array, headers: link('<https://api.test/v1/items?since=46>; rel="next"'), items: array, warn: () => undefined });
  assert.deepEqual(follow, { done: false, edit: { kind: "url", url: "https://api.test/v1/items?since=46" } });
  assert.deepEqual(step(loose, { data: [1], next_cursor: "c2" }, undefined, link('</v1/items?after=x>; rel="next"')), { done: false, edit: { kind: "set", slot, value: "c2" } });
  assert.equal(nextStep({ step: loose, request: { params: {}, body: undefined }, url, body: array, headers: new Headers(), items: array, warn: () => undefined }).done, true);
  let warned = "";
  const other = nextStep({ step: loose, request: { params: {}, body: undefined }, url, body: array, headers: link('<https://evil.test/x>; rel="next"'), items: array, warn: (line) => { warned = line; } });
  assert.equal(other.done, true);
  assert.match(warned, /another origin/);
  // A named cursor field that is empty ends the list: the body said so, and a Link header does not overrule it.
  assert.equal(step({ kind: "cursor", param: slot, next: ["next"] }, { data: [1], next: null }, undefined, link('</v1/items?after=x>; rel="next"')).done, true);
});

test("afterId, page and offset", () => {
  const after = { kind: "afterId", param: slot, id: ["data", "id"], hasMore: ["has_more"] } as const;
  assert.deepEqual(step(after, { data: [{ id: "a1" }, { id: "a2" }], has_more: true }), { done: false, edit: { kind: "set", slot, value: "a2" } });
  assert.equal(step(after, { data: [{ id: "a1" }], has_more: false }).done, true);
  const page = { kind: "page", param: slot, start: 1, totalPages: ["total"] } as const;
  assert.deepEqual(step(page, { data: [1], total: 3 }), { done: false, edit: { kind: "set", slot, value: 2 } });
  assert.equal(step(page, { data: [1], total: 3 }, { params: { p: 3 }, body: undefined }).done, true);
  assert.equal(step({ kind: "page", param: slot, start: 0 }, { data: [] }).done, true);
  const offset = { kind: "offset", param: slot, total: ["total"] } as const;
  assert.deepEqual(step(offset, { data: [1, 2], total: 5 }, { params: { p: 2 }, body: undefined }), { done: false, edit: { kind: "set", slot, value: 4 } });
  assert.equal(step(offset, { data: [1], total: 5 }, { params: { p: 4 }, body: undefined }).done, true);
});

test("link header and next URL: same origin followed, another origin stops (link) or is refused (next URL)", () => {
  assert.equal(linkNext('</a?page=2>; rel="next", </a?page=9>; rel="last"'), "/a?page=2");
  assert.equal(linkNext('</a?page=1>; rel="prev first"'), undefined);
  let warned = "";
  const other = nextStep({ step: { kind: "linkHeader" }, request: { params: {}, body: undefined }, url, body: [1], headers: new Headers({ link: '<https://evil.test/x>; rel="next"' }), items: [1], warn: (line) => { warned = line; } });
  assert.equal(other.done, true);
  assert.match(warned, /another origin/);
  const nextUrl = { kind: "nextUrl", next: ["next"] } as const;
  assert.deepEqual(step(nextUrl, { data: [1], next: "/v1/items?after=2" }), { done: false, edit: { kind: "url", url: "https://api.test/v1/items?after=2" } });
  const refused = step(nextUrl, { data: [1], next: "https://evil.test/x" });
  assert.ok(!refused.done && "error" in refused && refused.error instanceof RedirectRefusedError);
});

test("page tokens round trip and a foreign token is refused", () => {
  const edit = { kind: "set", slot, value: "c/2+" } as const;
  assert.deepEqual(decodePageToken(encodePageToken(edit)), edit);
  assert.match(encodePageToken(edit), /^[A-Za-z0-9_-]+$/);
  assert.throws(() => decodePageToken("not-a-token"), ValidationError);
});
