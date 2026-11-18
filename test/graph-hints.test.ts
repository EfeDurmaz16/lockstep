import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HTTP_METHODS } from "../src/ir.js";
import { operationKey } from "../src/match/key.js";
import { cursorAt } from "../src/source/cursor.js";
import type { SourceDocument } from "../src/source/document.js";
import { isRecord } from "../src/source/json.js";
import { loadApi } from "../src/source/load.js";
import { pointerOf } from "../src/source/pointers.js";
import { hintPath, readOperationHints, readTypeHints, type HintReading } from "../src/graph/hints.js";

const FIXTURES = "test/fixtures/hints";

function loadFixture(name: string): SourceDocument {
  const file = `${FIXTURES}/${name}`;
  return loadApi(file, { text: readFileSync(file, "utf8") });
}

/** Every operation's reading, keyed "METHOD path". */
function readAll(doc: SourceDocument): Map<string, HintReading> {
  const out = new Map<string, HintReading>();
  const paths = isRecord(doc.root.paths) ? doc.root.paths : {};
  for (const [path, item] of Object.entries(paths)) {
    if (!isRecord(item)) continue;
    for (const method of HTTP_METHODS) {
      if (!isRecord(item[method])) continue;
      const key = operationKey(method, path);
      out.set(key, readOperationHints(cursorAt(doc, pointerOf("paths", path, method), "operation"), key));
    }
  }
  return out;
}

const inline = (operation: Record<string, unknown>): HintReading => {
  const doc = loadApi("spec.json", { text: JSON.stringify({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/x": { post: { responses: { "200": { description: "ok" } }, ...operation } } } }) });
  return readOperationHints(cursorAt(doc, "#/paths/~1x/post", "operation"), "POST /x");
};

describe("owner hints on the Polar slice (Speakeasy)", () => {
  const readings = readAll(loadFixture("polar-slice.json"));

  it("gives every declared pagination a totalPagesPath terminal with source owner-hint", () => {
    const declared = [...readings].filter(([, reading]) => reading.pagination);
    expect(declared.map(([key]) => key)).toEqual([
      "GET /v1/events/names",
      "GET /v1/customers/{id}/members",
      "GET /v1/customer-portal/members",
      "GET /v1/event-types/",
    ]);
    for (const [key, reading] of declared) {
      expect(reading.pagination, key).toMatchObject({ source: "owner-hint", confidence: "high" });
      expect(reading.pagination!.value, key).toEqual({
        scheme: { kind: "page", in: { in: "query", name: "page" }, start: 1, terminal: { totalPagesPath: ["pagination", "max_page"] } },
        itemsPath: ["items"],
        limit: { in: "query", name: "limit" },
      });
      expect(reading.pagination!.pointer, key).toMatch(/\/x-speakeasy-pagination$/);
    }
  });

  it("reads the group as levels and the method as written", () => {
    expect(readings.get("GET /v1/customers/{id}/members")!.operation).toMatchObject({
      group: { value: ["customers", "members"], source: "owner-hint", pointer: "#/paths/~1v1~1customers~1{id}~1members/get/x-speakeasy-group" },
      method: { value: "list", source: "owner-hint" },
      vendor: "speakeasy",
    });
    expect(readings.get("GET /v1/oauth2/register/{client_id}")!.operation).toMatchObject({ group: { value: ["oauth2", "clients"] }, method: { value: "oauth2:get_client" } });
    for (const [key, reading] of readings) {
      expect(reading.operation.group, key).toBeDefined();
      expect(reading.diagnostics, key).toEqual([]);
    }
  });
});

describe("owner hints on the Cloudflare slice (Fern)", () => {
  const doc = loadFixture("cloudflare-slice.json");
  const readings = readAll(doc);

  it("reads the group and method hints, a dotted group as nested levels", () => {
    expect(readings.get("GET /accounts")!.operation).toMatchObject({ group: { value: ["accounts"] }, method: { value: "list" }, vendor: "fern" });
    expect(readings.get("GET /accounts/{account_id}/access/apps/ca")!.operation).toMatchObject({
      group: { value: ["zero-trust", "access", "applications", "short-lived-certificates"], source: "owner-hint", confidence: "high" },
      method: { value: "list" },
    });
    const named = [...readings.values()].filter((reading) => reading.operation.group && reading.operation.method);
    expect(named).toHaveLength(7);
    expect(readings.get("GET /zones/{zone_id}/settings/nel")!.operation).toEqual({});
  });

  it("reads x-fern-pagination as a cursor with its items path", () => {
    const reading = readings.get("GET /accounts/{account_id}/containers/applications")!;
    expect(reading.pagination).toMatchObject({ source: "owner-hint" });
    expect(reading.pagination!.value).toEqual({
      scheme: { kind: "cursor", in: { in: "query", name: "page_token" }, nextPath: ["result_info", "next_page_token"] },
      itemsPath: ["result"],
    });
  });

  it("marks the documented Stainless keys without a diagnostic and keeps Fern as the vendor", () => {
    for (const key of ["DELETE /accounts/{account_id}/cloudforce-one/events/categories/{category_id}", "POST /accounts/{account_id}/dlp/custom_prompt_topics"]) {
      expect(readings.get(key)!.operation.vendor, key).toBe("fern");
      expect(readings.get(key)!.diagnostics, key).toEqual([]);
    }
  });

  it("reads x-fern-type-name on a schema", () => {
    expect(readTypeHints(cursorAt(doc, "#/components/schemas/stream_liveInput", "schema"))).toEqual({
      name: { value: "LiveInputId", source: "owner-hint", confidence: "high", pointer: "#/components/schemas/stream_liveInput/x-fern-type-name" },
    });
  });
});

describe("owner hints on the OpenAI slice (Stainless)", () => {
  const doc = loadFixture("openai-slice.json");
  const readings = readAll(doc);

  it("finds no names in the spec: Stainless keeps them in its config", () => {
    expect(readings.size).toBe(6);
    for (const [key, reading] of readings) {
      expect(reading.operation, key).toEqual({});
      expect(reading.pagination, key).toBeUndefined();
      expect(reading.diagnostics, key).toEqual([]);
    }
  });

  it("reads no type name from schemas that carry only x-stainless-* keys", () => {
    expect(readTypeHints(cursorAt(doc, "#/components/schemas/LiveConnectParams", "schema"))).toBeUndefined();
  });
});

describe("readOperationHints on single operations", () => {
  it("records an x-stainless key it does not understand with an info row and vendor stainless", () => {
    const reading = inline({ "x-stainless-pagination-property": { purpose: "next_cursor_field" }, "x-stainless-skip": ["go"] });
    expect(reading.operation).toEqual({ vendor: "stainless" });
    expect(reading.diagnostics).toEqual([{
      code: "hint.stainless",
      severity: "info",
      message: "x-stainless-pagination-property is not read; Stainless keeps SDK names and settings in its own config, not in the spec",
      pointer: "#/paths/~1x/post/x-stainless-pagination-property",
      operation: "POST /x",
    }]);
  });

  it("keeps x-lockstep-name apart as a declared fact, and reads code samples under both spellings", () => {
    const reading = inline({
      "x-lockstep-name": " emails.send ",
      "x-codeSamples": [{ lang: "curl", source: "curl -X POST /x" }, { lang: "js" }],
      "x-code-samples": [{ lang: "python", label: "Python3", source: "client.x()" }],
    });
    expect(reading.operation.lockstepName).toEqual({ value: "emails.send", source: "declared", confidence: "high", pointer: "#/paths/~1x/post/x-lockstep-name" });
    expect(reading.operation.codeSamples).toEqual([
      { lang: "curl", source: "curl -X POST /x", pointer: "#/paths/~1x/post/x-codeSamples/0" },
      { lang: "python", label: "Python3", source: "client.x()", pointer: "#/paths/~1x/post/x-code-samples/0" },
    ]);
    expect(reading.operation.vendor).toBeUndefined();
  });

  it("reads a Fern array group as nested levels, a Fern method with no group as the client root, and a Speakeasy array as several namespaces", () => {
    expect(inline({ "x-fern-sdk-group-name": ["users", "notifications"], "x-fern-sdk-method-name": "send" }).operation)
      .toMatchObject({ group: { value: ["users", "notifications"] }, method: { value: "send" }, vendor: "fern" });
    expect(inline({ "x-fern-sdk-method-name": "send" }).operation.group).toMatchObject({ value: [], pointer: "#/paths/~1x/post/x-fern-sdk-method-name" });
    expect(inline({ "x-speakeasy-group": ["drinks.wine", "cellar"] }).operation.group).toMatchObject({ value: ["drinks", "wine"], why: "also placed in cellar" });
  });

  it("reads Fern offset with and without step, next_uri, and Speakeasy cursor and url", () => {
    expect(inline({ "x-fern-pagination": { offset: "$request.page_number", results: "$response.results" } }).pagination!.value)
      .toEqual({ scheme: { kind: "page", in: { in: "query", name: "page_number" }, start: 1, terminal: "emptyPage" }, itemsPath: ["results"] });
    expect(inline({ "x-fern-pagination": { offset: "$request.offset", step: "$request.limit", results: "$response.data" } }).pagination!.value)
      .toEqual({ scheme: { kind: "offset", in: { in: "query", name: "offset" } }, limit: { in: "query", name: "limit" }, itemsPath: ["data"] });
    expect(inline({ "x-fern-pagination": { next_uri: "$response.next_page_url", results: "$response.results" } }).pagination!.value)
      .toEqual({ scheme: { kind: "nextUrl", nextPath: ["next_page_url"], sameOrigin: true }, itemsPath: ["results"] });
    expect(inline({ "x-speakeasy-pagination": { type: "cursor", inputs: [{ name: "since", in: "requestBody", type: "cursor" }], outputs: { nextCursor: "$.next", results: "$.data" } } }).pagination!.value)
      .toEqual({ scheme: { kind: "cursor", in: { in: "body", name: "since" }, nextPath: ["next"] }, itemsPath: ["data"] });
    expect(inline({ "x-speakeasy-pagination": { type: "url", outputs: { nextUrl: "$.next" } } }).pagination!.value)
      .toEqual({ scheme: { kind: "nextUrl", nextPath: ["next"], sameOrigin: true } });
  });

  it("ignores a pagination hint whose path is not plain, with hint.unusable", () => {
    const reading = inline({ "x-speakeasy-pagination": { type: "cursor", inputs: [{ name: "since", in: "parameters", type: "cursor" }], outputs: { nextCursor: "$.data.resultArray[-1].created_at" } } });
    expect(reading.pagination).toBeUndefined();
    expect(reading.diagnostics).toMatchObject([{ code: "hint.unusable", severity: "info", pointer: "#/paths/~1x/post/x-speakeasy-pagination" }]);
    expect(reading.operation.vendor).toBe("speakeasy");
  });

  it("reads x-speakeasy-retries into codes and ranges", () => {
    expect(inline({ "x-speakeasy-retries": { strategy: "backoff", statusCodes: ["5XX", 429, "408", "429"], retryConnectionErrors: true } }).retries)
      .toMatchObject({ value: { statuses: [408, 429], ranges: ["5XX"], connectionErrors: true }, source: "owner-hint" });
  });

  it("reads only x-lockstep-name when vendor hints are off", () => {
    const doc = loadApi("spec.json", { text: JSON.stringify({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/x": { get: {
      responses: {}, "x-lockstep-name": "things.list", "x-speakeasy-group": "a", "x-fern-pagination": { offset: "$request.page" },
    } } } }) });
    const cursor = cursorAt(doc, "#/paths/~1x/get", "operation");
    const reading = readOperationHints(cursor, "GET /x", { vendorHints: false });
    expect(reading).toEqual({ operation: { lockstepName: { value: "things.list", source: "declared", confidence: "high", pointer: "#/paths/~1x/get/x-lockstep-name" } }, diagnostics: [] });
    expect(cursor.rest()).toEqual(["responses", "x-speakeasy-group", "x-fern-pagination"]);
  });

  it("takes every key it reads, so the lowerer's rest() does not see them", () => {
    const doc = loadApi("spec.json", { text: JSON.stringify({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths: { "/x": { get: {
      responses: {}, "x-fern-sdk-group-name": "a", "x-fern-sdk-method-name": "b", "x-speakeasy-retries": { statusCodes: [500] }, "x-stainless-naming": {}, "x-other": 1,
    } } } }) });
    const cursor = cursorAt(doc, "#/paths/~1x/get", "operation");
    readOperationHints(cursor, "GET /x");
    expect(cursor.rest()).toEqual(["responses", "x-other"]);
  });
});

describe("hintPath", () => {
  it("reads plain JSONPath and runtime expressions", () => {
    expect(hintPath("$.pagination.max_page")).toEqual(["pagination", "max_page"]);
    expect(hintPath("$response.body#/next")).toEqual(["next"]);
    expect(hintPath("$response.body#/meta/next~1page")).toEqual(["meta", "next/page"]);
    expect(hintPath("$response.body")).toEqual([]);
    expect(hintPath("$")).toEqual([]);
    expect(hintPath("$response.result_info.next_page_token")).toEqual(["result_info", "next_page_token"]);
    expect(hintPath("$.data[0]['next cursor']")).toEqual(["data", 0, "next cursor"]);
  });

  it("is undefined on an expression that is not a plain path", () => {
    for (const expression of ["$.data.resultArray[-1].created_at", "$..next", "$.data[*].id", "$.items[?(@.id)]", "$response.header.Link", "$request.cursor", "next", "$response.statusCode", "$.a..b"]) {
      expect(hintPath(expression), expression).toBeUndefined();
    }
  });
});
