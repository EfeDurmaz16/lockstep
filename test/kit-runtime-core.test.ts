// The small rules of the kit runtime core (design-pr7 stage R1): src/kit-runtime/core imports nothing outside
// src/kit-runtime and no MCP package and only core/invoke.ts calls a bridge; the deadline's reasons; the page token's
// round trip and the filters hash; the one status map; next steps dropped when they cannot be filled; the bridge's
// input mapping and its reading of the runtime's errors by brand.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { createDeadline, deadlineReasonOf } from "../src/kit-runtime/core/deadline.js";
import { fillFrom, nextSteps, reasonForStatus, STATUS_REASON } from "../src/kit-runtime/core/errors.js";
import { decodePageToken, encodePageToken, filtersHash } from "../src/kit-runtime/core/paging.js";
import { tableFromMemory } from "../src/kit-runtime/core/row.js";
import { createTsBridge, nextOf, toCallInput, type TsClientLike } from "../src/kit-runtime/core/ts-bridge.js";
import { WarningLog, warningsFor } from "../src/kit-runtime/core/warnings.js";
import { FailureError } from "../src/kit-runtime/core/errors.js";
import { invoke } from "../src/kit-runtime/core/invoke.js";
import type { SdkNext } from "../src/kit-runtime/core/sdk-bridge.js";
import { contextOf, fakeBridge, planTable, rowOf, specFor, targetOf } from "./fixtures/kit-runtime/harness.js";

const CORE = "src/kit-runtime/core";
const sources = readdirSync(CORE).filter((name) => name.endsWith(".ts")).map((name) => ({ name, text: readFileSync(join(CORE, name), "utf8") }));
const specifiers = (text: string): string[] => [...text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((found) => found[1]!);

describe("import rules of src/kit-runtime/core", () => {
  it("imports only its own folder and Node built-ins: nothing else of src, no MCP package", () => {
    for (const { name, text } of sources) {
      for (const specifier of specifiers(text)) {
        const ok = specifier.startsWith("node:") || (specifier.startsWith("./") && !specifier.includes("/..") && !specifier.slice(2).includes("/"));
        expect(ok, `${name} imports ${specifier}`).toBe(true);
        expect(specifier, name).not.toMatch(/modelcontextprotocol/);
      }
    }
  });

  it("calls the bridge only from invoke.ts (paging receives it from invoke)", () => {
    const callers = sources.filter(({ text }) => /\.sdk\.(call|page|stream)\(|deps\.sdk\.page\(/.test(text)).map(({ name }) => name).sort();
    expect(callers).toEqual(["invoke.ts", "paging.ts"]);
    const invokers = sources.filter(({ text }) => /\bcollect\(/.test(text) && !/export async function collect/.test(text)).map(({ name }) => name);
    expect(invokers).toEqual(["invoke.ts"]);
  });
});

describe("createDeadline", () => {
  it("says why it ended: the budget, a cancel, or the parent", async () => {
    const short = createDeadline(20);
    await new Promise((done) => setTimeout(done, 40));
    expect(short.expired()).toBe(true);
    expect(short.reason).toBe("timeout");
    expect(deadlineReasonOf(short.signal.reason)).toBe("timeout");
    const cancelled = createDeadline(10_000);
    cancelled.cancel("interrupted");
    expect(cancelled.reason).toBe("interrupted");
    expect(cancelled.remainingMs()).toBe(0);
    const parent = new AbortController();
    const child = createDeadline(10_000, parent.signal);
    parent.abort();
    expect(child.reason).toBe("cancelled");
    expect(child.signal.aborted).toBe(true);
  });
});

describe("the page token", () => {
  const table = planTable(specFor("harbor")!);
  const list = rowOf(table, "GET /v1/orders");

  it("round-trips, and the filters hash ignores the paging inputs and nothing else", () => {
    const base = { path: {}, query: { status: "paid" }, headers: {}, cookies: {} };
    const filters = filtersHash(list, base);
    expect(filtersHash(list, { ...base, query: { status: "paid", limit: 5, cursor: "c9" } })).toBe(filters);
    expect(filtersHash(list, { ...base, query: { status: "shipped" } })).not.toBe(filters);
    const token = { v: 1 as const, op: list.key, kind: "cursor" as const, state: "abc", skip: 2, filters };
    expect(decodePageToken(encodePageToken(token), list, filters)).toEqual({ ok: true, token });
    const other = decodePageToken(encodePageToken(token), list, filtersHash(list, { ...base, query: { status: "shipped" } }));
    expect(other.ok ? undefined : other.failure).toMatchObject({ reason: "usage", message: "this cursor was made with other filters", sent: "none" });
  });
});

describe("errors", () => {
  it("has one status map, with api_error for any status it does not list", () => {
    expect(STATUS_REASON[401]).toBe("auth_rejected");
    expect(reasonForStatus(404)).toBe("not_found");
    expect(reasonForStatus(418)).toBe("api_error");
    expect(Object.isFrozen(STATUS_REASON)).toBe(true);
  });

  it("drops a next step whose required inputs cannot be filled from the call", async () => {
    const table = planTable(specFor("harbor")!);
    const item = rowOf(table, "POST /v1/orders/{id}/items");
    const items = rowOf(table, "GET /v1/orders/{id}/items");
    expect(fillFrom(items, { path: { id: "ord_1" }, query: {}, headers: {}, cookies: {} })).toEqual({ path: { id: "ord_1" } });
    expect(fillFrom(rowOf(table, "GET /v1/customers/{id}"), { path: {}, query: {}, headers: {}, cookies: {} })).toBeUndefined();
    const steps = await nextSteps(item, "outcome_unknown", { path: { id: "ord_1" }, query: {}, headers: {}, cookies: {}, body: { sku: "s", quantity: 1 } }, tableFromMemory(table));
    expect(steps).toEqual([{ op: "GET /v1/orders/{id}/items", args: { path: { id: "ord_1" } } }]);
  });
});

describe("warnings", () => {
  it("gives a deprecation header once per operation per log, and a rate-limit wait every time", () => {
    const row = rowOf(planTable(specFor("harbor")!), "GET /v1/customers");
    const log = new WarningLog();
    expect(warningsFor(row, { headers: { Deprecation: "true" }, rateLimitedMs: 20 }, log).map((warning) => warning.kind)).toEqual(["deprecation-header", "rate-limited"]);
    expect(warningsFor(row, { headers: { Deprecation: "true" }, rateLimitedMs: 20 }, log).map((warning) => warning.kind)).toEqual(["rate-limited"]);
  });
});

describe("the TypeScript bridge", () => {
  const table = planTable(specFor("harbor")!);

  it("maps the neutral input to the runtime's: path values in descriptor order, params by wire name, the page size in its slot", () => {
    const list = rowOf(table, "GET /v1/orders");
    expect(toCallInput(list.sdk.descriptor, { path: {}, query: { status: "paid", cursor: "c1" }, headers: {}, cookies: {} }, 3)).toEqual({ path: [], params: { cursor: "c1", status: "paid", limit: 3 } });
    const items = rowOf(table, "POST /v1/orders/{id}/items");
    expect(toCallInput(items.sdk.descriptor, { path: { id: "ord_1" }, query: {}, headers: {}, cookies: {}, body: { sku: "s", quantity: 1 } })).toEqual({ path: ["ord_1"], params: {}, body: { sku: "s", quantity: 1 } });
  });

  it("reads the next request out of the SDK's page token: a value for one input, or a whole URL", async () => {
    const runtime = (await import(pathToFileURL(resolve("runtime/ts/src/pagination.ts")).href)) as { encodePageToken(edit: unknown): string };
    expect(nextOf(runtime.encodePageToken({ kind: "set", slot: { in: "query", name: "cursor" }, value: "c/2+é" }))).toEqual({ kind: "set", in: "query", name: "cursor", value: "c/2+é" });
    expect(nextOf(runtime.encodePageToken({ kind: "set", slot: { in: "body", name: "page" }, value: 3 }))).toEqual({ kind: "set", in: "body", name: "page", value: 3 });
    expect(nextOf(runtime.encodePageToken({ kind: "url", url: "https://api.test/v1/items?page=2" }))).toEqual({ kind: "url", url: "https://api.test/v1/items?page=2" });
    expect(nextOf("not-a-token")).toBeUndefined();
    expect(nextOf(runtime.encodePageToken({ kind: "set", slot: { in: "path", name: "id" }, value: 1 }))).toBeUndefined();
  });

  it("names no next page on one page whose next is a URL, since no input takes it", async () => {
    const row = rowOf(table, "GET /v1/orders");
    const page = (next: SdkNext) => fakeBridge([{ page: [{ id: "ord_1" }], hasNext: true, token: "t", next }]);
    const byUrl = await invoke(row, { values: {} }, contextOf(table, page({ kind: "url", url: "https://api.example.com/v1/orders?after=1" }), targetOf("https://api.example.com"), { mode: "call" }));
    expect(byUrl.ok).toBe(true);
    expect(byUrl.meta.page).toBeUndefined();
    const bySlot = await invoke(row, { values: {} }, contextOf(table, page({ kind: "set", in: "query", name: "cursor", value: "c2" }), targetOf("https://api.example.com"), { mode: "call" }));
    expect(bySlot.meta.page).toEqual({ next: "c2", fetched: 1, complete: false, input: "query:cursor" });
  });

  it("reads a runtime error by its brand and fields, and calls nothing it was not asked to", () => {
    const brand = Symbol.for("lockstep.runtime.error");
    const error = Object.assign(new Error("404: gone"), { kind: "not-found", status: 404, code: "gone", requestId: "req_1", retryable: false, headers: new Headers({ "x-request-id": "req_1" }), [brand]: ["NotFoundError", "ApiError"] });
    const never = (): never => {
      throw new Error("not called");
    };
    const client: TsClientLike = { withOptions: never, call: never, list: never, stream: never };
    const bridge = createTsBridge(client, tableFromMemory(table));
    expect(bridge.classify(error)).toMatchObject({ kind: "api", status: 404, code: "gone", requestId: "req_1", sent: "maybe", headers: { "x-request-id": "req_1" } });
    expect(bridge.classify(new Error("not the SDK's"))).toBeUndefined();
    const missing = Object.assign(new Error("no credential"), { kind: "missing-credential", [brand]: ["MissingCredentialError"] });
    expect(bridge.classify(missing)).toMatchObject({ kind: "config", code: "missing-credential", sent: "none" });
  });
});

describe("stream mode", () => {
  const table = planTable(specFor("harbor")!);
  const row = rowOf(table, "GET /v1/customers/{id}");
  const raw = { values: { "path:id": "cus_1" } };

  it("opens the stream before answering, yields every event, and turns an open failure into a result", async () => {
    const events = await invoke(row, raw, contextOf(table, fakeBridge([{ page: [{ n: 1 }, { n: 2 }], hasNext: false }]), targetOf("https://api.example.com"), { mode: "stream" }));
    expect(events.ok).toBe(true);
    const seen: unknown[] = [];
    if (events.ok) for await (const event of events.data as AsyncIterable<unknown>) seen.push(event);
    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
    const refused = await invoke(row, raw, contextOf(table, fakeBridge([{ failure: { kind: "api", status: 503, sent: "yes", message: "busy" } }]), targetOf("https://api.example.com"), { mode: "stream" }));
    expect(refused.ok ? undefined : refused.failure).toMatchObject({ reason: "api_error", status: 503 });
  });

  it("refuses to read an event-stream operation as one value, before anything is sent", async () => {
    const sse = { ...row, response: { ...row.response, kind: "sse" as const } };
    const bridge = fakeBridge();
    const result = await invoke(sse, raw, contextOf(table, bridge, targetOf("https://api.example.com")));
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "unsupported", sent: "none" });
    expect(bridge.calls).toHaveLength(0);
  });

  it("throws a FailureError carrying the classified failure when the stream breaks after it opened", async () => {
    const bridge = fakeBridge();
    bridge.stream = () => ({
      async *[Symbol.asyncIterator]() {
        yield { n: 1 };
        throw new Error("not classified");
      },
    });
    const result = await invoke(row, raw, contextOf(table, bridge, targetOf("https://api.example.com"), { mode: "stream" }));
    expect(result.ok).toBe(true);
    const seen: unknown[] = [];
    let thrown: unknown;
    try {
      if (result.ok) for await (const event of result.data as AsyncIterable<unknown>) seen.push(event);
    } catch (error) {
      thrown = error;
    }
    expect(seen).toEqual([{ n: 1 }]);
    expect(thrown).toBeInstanceOf(FailureError);
    expect((thrown as FailureError).failure.reason).toBe("internal");
  });
});
