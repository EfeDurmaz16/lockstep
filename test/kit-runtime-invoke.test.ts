// invoke() over the real TypeScript client of a generated Harbor kit, on wirekit's recording server (design-pr7 5.2,
// stage R1). HTTP is the oracle: every count below is a count of requests that reached a real socket.
//
// A refused call sends 0 requests (validation, the gate, a missing credential); an unsafe write is sent once without a
// key and at most three times with one; a connection dropped after a write gives outcome_unknown with the key; a 2 s
// budget ends within 2.3 s across retries and Retry-After; --limit 5 on a page size of 2 fetches 3 pages, and on an API
// that ignores the size returns exactly 5 rows and a token that resumes at row 6; a token made with other filters is
// refused before anything is sent.
import { createServer } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDeadline } from "../src/kit-runtime/core/deadline.js";
import { invoke, type InvokeContext } from "../src/kit-runtime/core/invoke.js";
import type { KitTable } from "../src/kit-runtime/core/row.js";
import { createTsBridge } from "../src/kit-runtime/core/ts-bridge.js";
import type { RawArgs } from "../src/kit-runtime/core/validate.js";
import { WarningLog } from "../src/kit-runtime/core/warnings.js";
import { header, startRecordingServer, type RecordingServer, type Respond, type WireRequest } from "../src/wirekit/index.js";
import { consentOf, contextOf, generatedKit, rowOf, specFor, targetOf, type GeneratedKit } from "./fixtures/kit-runtime/harness.js";

let kit: GeneratedKit;
let server: RecordingServer;
let respond: ((request: WireRequest) => Respond | undefined) | undefined;
let table: KitTable;

beforeAll(async () => {
  kit = await generatedKit(specFor("harbor")!, "lockstep-kit-runtime-harbor-");
  table = kit.table;
  server = await startRecordingServer({ responder: (request) => respond?.(request) });
}, 120_000);
afterAll(async () => {
  await server?.close();
  kit?.cleanup();
});
beforeEach(() => {
  server.reset();
  respond = undefined;
});

/** A fresh client per call site, so the client-wide retry budget of one test never reaches another. */
function context(partial: Partial<InvokeContext> = {}): InvokeContext {
  const client = new kit.Client({ baseUrl: server.url, apiKey: "sk_client_placeholder_0001" });
  const ctx = contextOf(table, createTsBridge(client, { operation: (key) => Promise.resolve(table.operations.find((row) => row.key === key)) }), targetOf(server.url), partial);
  return ctx;
}

const customer = { id: "cus_1", email: "ada@example.com", name: "Ada", phone: null, created_at: "2026-11-18T00:00:00Z" };
const create: RawArgs = { values: { "body:email": "ada@example.com", "body:name": "Ada" } };
const busy = (status = 503): Respond => ({ status, headers: { "retry-after-ms": "10" }, body: { json: { error: "busy" } } });

describe("a refused call sends nothing", () => {
  it("refuses an invalid input before the network", async () => {
    server.load({ steps: [{ match: {}, respond: [{ status: 201, body: { json: customer } }] }] });
    const result = await invoke(rowOf(table, "POST /v1/customers"), { values: { "body:email": "ada@example.com" } }, context());
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "validation", sent: "none" });
    expect(server.exchanges()).toHaveLength(0);
  });

  it("refuses a write in read-only mode before the network", async () => {
    server.load({ steps: [{ match: {}, respond: [{ status: 201, body: { json: customer } }] }] });
    const result = await invoke(rowOf(table, "POST /v1/customers"), create, context({ consent: consentOf({ readOnly: true, yes: true }) }));
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "unsupported", sent: "none" });
    expect(server.exchanges()).toHaveLength(0);
  });

  it("refuses a call with no credential before the network", async () => {
    server.load({ steps: [{ match: {}, respond: [{ status: 200, body: { json: customer } }] }] });
    const ctx = context();
    ctx.target = targetOf(server.url, { credential: undefined });
    const result = await invoke(rowOf(table, "GET /v1/customers/{id}"), { values: { "path:id": "cus_1" } }, ctx);
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "auth_missing", sent: "none" });
    expect(result.ok ? "" : result.failure.message).toContain("HARBOR_API_KEY");
    expect(server.exchanges()).toHaveLength(0);
  });

  it("plans a dry run with the secrets redacted and sends nothing", async () => {
    const result = await invoke(rowOf(table, "POST /v1/customers"), { values: { "body:email": "sk_test_runtime_core_0001@x.y", "body:name": "Ada" } }, context({ dryRun: true, idempotencyKey: "k-dry" }));
    expect(result.ok).toBe(true);
    expect(result.meta.planned).toMatchObject({ method: "POST", url: `${server.url}/v1/customers`, headers: { "idempotency-key": "k-dry", "user-agent": "harbor-cli/0.1.0" } });
    expect(JSON.stringify(result.meta.planned)).not.toContain("sk_test_runtime_core_0001");
    expect(server.exchanges()).toHaveLength(0);
  });
});

describe("retries of an unsafe write", () => {
  it("sends a write with no key once", async () => {
    server.load({ steps: [{ match: { method: "POST", path: "/v1/customers" }, respond: [busy()] }] });
    const result = await invoke(rowOf(table, "POST /v1/customers"), create, context());
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "api_error", status: 503, sent: "yes" });
    expect(server.exchanges()).toHaveLength(1);
  });

  it("sends a write with a key at most three times, with the same key each time", async () => {
    server.load({ steps: [{ match: { method: "POST", path: "/v1/customers" }, respond: [busy()] }] });
    const result = await invoke(rowOf(table, "POST /v1/customers"), create, context({ idempotencyKey: "k-retry-1" }));
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "api_error", sent: "yes", idempotencyKey: "k-retry-1" });
    const seen = server.exchanges();
    expect(seen).toHaveLength(3);
    expect(seen.map((exchange) => header(exchange.request, "idempotency-key"))).toEqual(["k-retry-1", "k-retry-1", "k-retry-1"]);
    expect(result.meta.attempts).toBe(3);
  });

  it("retries a read without a key and reports the attempts", async () => {
    server.load({ steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, respond: [busy(), { status: 200, body: { json: customer } }] }] });
    const result = await invoke(rowOf(table, "GET /v1/customers/{id}"), { values: { "path:id": "cus_1" } }, context());
    expect(result.ok).toBe(true);
    expect(result.meta).toMatchObject({ attempts: 2, status: 200 });
    expect(server.exchanges()).toHaveLength(2);
  });
});

describe("a write whose answer never came", () => {
  it("is outcome_unknown with the key echoed and the read that checks it", async () => {
    server.load({ steps: [{ match: { method: "POST", path: "/v1/customers" }, fault: { kind: "reset" }, faultOn: [0, 1, 2], respond: [{ status: 201, body: { json: customer } }] }] });
    const result = await invoke(rowOf(table, "POST /v1/customers"), create, context({ idempotencyKey: "k-lost-1" }));
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "outcome_unknown", sent: "maybe", idempotencyKey: "k-lost-1", retryable: true });
    expect(result.ok ? [] : result.failure.next).toEqual([{ op: "GET /v1/customers", args: {} }]);
    expect(server.exchanges()).toHaveLength(3);
  });

  it("without a key is sent once and is not retryable", async () => {
    server.load({ steps: [{ match: { method: "POST", path: "/v1/customers" }, fault: { kind: "reset" }, respond: [{ status: 201, body: { json: customer } }] }] });
    const result = await invoke(rowOf(table, "POST /v1/customers"), create, context());
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "outcome_unknown", sent: "maybe", retryable: false });
    expect(server.exchanges()).toHaveLength(1);
  });

  it("is a plain network failure, sent none, when the connection was refused", async () => {
    const port = await new Promise<number>((done) => {
      const probe = createServer().listen(0, "127.0.0.1", () => {
        const address = probe.address() as { port: number };
        probe.close(() => done(address.port));
      });
    });
    const ctx = context();
    ctx.target = targetOf(`http://127.0.0.1:${port}`);
    const result = await invoke(rowOf(table, "POST /v1/customers"), create, ctx);
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "network", sent: "none" });
  });
});

describe("one deadline", () => {
  it("ends a 2 s budget within 2.3 s across a Retry-After wait and a hung retry", async () => {
    server.load({ steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, fault: { kind: "hang", ms: 30_000 }, faultOn: [1, 2, 3], respond: [{ status: 503, headers: { "retry-after": "1" }, body: { json: { error: "busy" } } }] }] });
    const started = performance.now();
    const result = await invoke(rowOf(table, "GET /v1/customers/{id}"), { values: { "path:id": "cus_1" } }, context({ deadline: createDeadline(2000), maxRetries: 5 }));
    const elapsed = performance.now() - started;
    expect(result.ok ? undefined : result.failure.reason).toBe("timeout");
    expect(elapsed).toBeGreaterThan(1900);
    expect(elapsed).toBeLessThan(2300);
    console.log(`kit-runtime deadline: a 2000 ms budget ended after ${Math.round(elapsed)} ms`);
    expect(server.exchanges().length).toBe(2);
  });

  it("does not wait for a Retry-After longer than the budget left", async () => {
    server.load({ steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, respond: [{ status: 429, headers: { "retry-after": "5" }, body: { json: { error: "slow down" } } }] }] });
    const started = performance.now();
    const result = await invoke(rowOf(table, "GET /v1/customers/{id}"), { values: { "path:id": "cus_1" } }, context({ deadline: createDeadline(2000) }));
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "rate_limited", status: 429, retryable: true, detail: { retryAfterMs: 5000 } });
    expect(server.exchanges()).toHaveLength(1);
  });
});

/** Twelve orders, served from a cursor that is the offset; `ignore` sends 4 rows whatever the limit. */
function orders(ignore: boolean): (request: WireRequest) => Respond | undefined {
  const all = Array.from({ length: 12 }, (_, at) => ({ id: `ord_${at + 1}`, customer_id: "cus_1", status: at % 2 ? "paid" : "open", total: 100, created_at: "2026-11-18T00:00:00Z" }));
  return (request) => {
    if (request.method !== "GET" || request.path !== "/v1/orders") return undefined;
    const query = new URLSearchParams(request.query);
    const offset = Number(query.get("cursor") ?? "0");
    const size = ignore ? 4 : Number(query.get("limit") ?? "10");
    const data = all.slice(offset, offset + size);
    const next = offset + data.length < all.length ? String(offset + data.length) : null;
    return { status: 200, body: { json: { data, next_cursor: next } } };
  };
}

describe("paging", () => {
  const list = (partial: Partial<InvokeContext> & { paging: NonNullable<InvokeContext["paging"]> }, raw: RawArgs = { values: {} }) =>
    invoke(rowOf(table, "GET /v1/orders"), raw, context({ mode: "collect", ...partial }));

  it("fetches 3 pages for --limit 5 on a page size of 2, asking 2, 2 and 1 rows, and resumes at row 6", async () => {
    respond = orders(false);
    const first = await list({ paging: { limit: 5, pageSize: 2, maxAll: 10_000 } });
    expect(first.ok).toBe(true);
    expect(first.ok ? (first.data as Array<{ id: string }>).map((row) => row.id) : []).toEqual(["ord_1", "ord_2", "ord_3", "ord_4", "ord_5"]);
    expect(server.exchanges().map((exchange) => new URLSearchParams(exchange.request.query).get("limit"))).toEqual(["2", "2", "1"]);
    expect(first.meta.page).toMatchObject({ fetched: 5, complete: false });
    server.reset();
    const second = await list({ paging: { limit: 2, pageSize: 2, next: String(first.meta.page!.next!), maxAll: 10_000 } });
    expect(second.ok ? (second.data as Array<{ id: string }>).map((row) => row.id) : []).toEqual(["ord_6", "ord_7"]);
  });

  it("returns exactly 5 rows from an API that ignores the size, and a token that resumes at row 6", async () => {
    respond = orders(true);
    const first = await list({ paging: { limit: 5, pageSize: 2, maxAll: 10_000 } });
    expect(first.ok ? (first.data as unknown[]).length : -1).toBe(5);
    expect(server.exchanges()).toHaveLength(2);
    server.reset();
    const second = await list({ paging: { limit: 3, next: String(first.meta.page!.next!), maxAll: 10_000 } });
    expect(second.ok ? (second.data as Array<{ id: string }>).map((row) => row.id) : []).toEqual(["ord_6", "ord_7", "ord_8"]);
  });

  it("names the API's own next cursor on one page (an MCP call, --raw), and null on the last page", async () => {
    // One request, through the SDK's page step: the next value is the one the list's cursor input takes back.
    respond = orders(false);
    const row = rowOf(table, "GET /v1/orders");
    const first = await invoke(row, { values: { "query:limit": 4 } }, context({ mode: "call" }));
    expect(first.ok ? (first.data as { data: unknown[] }).data.length : -1).toBe(4);
    expect(first.meta.page).toEqual({ next: "4", fetched: 4, complete: false, input: "query:cursor" });
    const last = await invoke(row, { values: { "query:limit": 10, "query:cursor": "8" } }, context({ mode: "call" }));
    expect(last.meta.page).toEqual({ next: null, fetched: 4, complete: true });
    expect(server.exchanges()).toHaveLength(2);
  });

  it("refuses a token made with other filters and sends nothing", async () => {
    respond = orders(false);
    const first = await list({ paging: { limit: 2, maxAll: 10_000 } }, { values: { "query:status": "paid" } });
    expect(first.ok).toBe(true);
    server.reset();
    const other = await list({ paging: { limit: 2, next: String(first.meta.page!.next!), maxAll: 10_000 } }, { values: { "query:status": "shipped" } });
    expect(other.ok ? undefined : other.failure).toMatchObject({ reason: "usage", sent: "none" });
    expect(other.ok ? "" : other.failure.message).toBe("this cursor was made with other filters");
    expect(server.exchanges()).toHaveLength(0);
  });

  it("walks every page with --all and says the list is complete", async () => {
    respond = orders(false);
    const all = await list({ paging: { all: true, pageSize: 5, maxAll: 10_000 } });
    expect(all.ok ? (all.data as unknown[]).length : -1).toBe(12);
    expect(all.meta.page).toEqual({ next: null, fetched: 12, complete: true });
  });
});

describe("answers", () => {
  it("names the list that holds the id when a get is not found", async () => {
    server.load({ steps: [{ match: { method: "GET", path: "/v1/customers/cus_404" }, respond: [{ status: 404, headers: { "x-request-id": "req_404" }, body: { json: { error: "no such customer" } } }] }] });
    const result = await invoke(rowOf(table, "GET /v1/customers/{id}"), { values: { "path:id": "cus_404" } }, context());
    expect(result.ok ? undefined : result.failure).toMatchObject({ reason: "not_found", status: 404, requestId: "req_404", sent: "yes", next: [{ op: "GET /v1/customers", args: {} }] });
  });

  it("warns once per operation for Deprecation and Sunset headers, sends the kit's user agent, and strips undocumented fields for MCP", async () => {
    server.load({ steps: [{ match: { method: "GET", path: "/v1/customers/cus_1" }, respond: [{ status: 200, headers: { deprecation: "true", sunset: "Wed, 01 Jul 2026 00:00:00 GMT" }, body: { json: { ...customer, internal: 1 } } }] }] });
    const log = new WarningLog();
    const once = await invoke(rowOf(table, "GET /v1/customers/{id}"), { values: { "path:id": "cus_1" } }, context({ warnings: log, surface: "mcp", strip: true }));
    const twice = await invoke(rowOf(table, "GET /v1/customers/{id}"), { values: { "path:id": "cus_1" } }, context({ warnings: log, surface: "mcp", strip: true }));
    expect(once.meta.warnings.map((warning) => warning.kind).sort()).toEqual(["deprecation-header", "sunset-header"]);
    expect(twice.meta.warnings).toEqual([]);
    expect(once.ok ? once.data : undefined).toEqual(customer);
    expect(server.exchanges().map((exchange) => header(exchange.request, "user-agent"))).toEqual(["harbor-mcp/0.1.0", "harbor-mcp/0.1.0"]);
    expect(server.exchanges().map((exchange) => header(exchange.request, "authorization"))).toEqual(["Bearer sk_test_runtime_core_0001", "Bearer sk_test_runtime_core_0001"]);
  });
});
