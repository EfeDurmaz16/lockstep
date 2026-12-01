import { request as httpRequest } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bodyJson, bodyText, header, headers } from "../src/wirekit/exchange.js";
import { validateScript } from "../src/wirekit/script.js";
import { RESPONDER_STEP, startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";

// Every case here goes over a real TCP socket to a real node:http server.

interface Raw {
  status?: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  error?: string;
}

/** A plain node:http request that reports what arrived, including a cut-off body or a reset. */
function raw(url: string, options: { method?: string; path: string; body?: string | Buffer; headers?: Record<string, string>; timeoutMs?: number }): Promise<Raw> {
  return new Promise((resolve) => {
    const target = new URL(options.path, url);
    const chunks: Buffer[] = [];
    let status: number | undefined;
    let responseHeaders: Raw["headers"] = {};
    let settled = false;
    const settle = (error?: string): void => {
      if (settled) return;
      settled = true;
      resolve({ status, headers: responseHeaders, body: Buffer.concat(chunks), ...(error ? { error } : {}) });
    };
    const req = httpRequest(target, { method: options.method ?? "GET", headers: { connection: "close", ...options.headers }, agent: false }, (res) => {
      status = res.statusCode;
      responseHeaders = res.headers;
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => settle(res.complete ? undefined : "incomplete"));
      res.on("error", (error) => settle(error.message));
      res.on("aborted", () => settle("aborted"));
      res.on("close", () => settle(res.complete ? undefined : "incomplete"));
    });
    req.on("error", (error) => settle((error as NodeJS.ErrnoException).code ?? error.message));
    if (options.timeoutMs) {
      req.setTimeout(options.timeoutMs, () => {
        req.destroy(new Error("client-timeout"));
      });
    }
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

let server: RecordingServer;
beforeEach(async () => {
  server = await startRecordingServer();
});
afterEach(async () => {
  await server.close();
});

describe("recording server: responses", () => {
  it("serves a 3-response sequence and repeats the last one", async () => {
    server.load({
      steps: [{ match: { method: "GET", path: "/v1/things" }, respond: [{ status: 200, body: { json: { n: 1 } } }, { status: 201, body: { text: "two" } }, { status: 202, body: { json: { n: 3 } } }] }],
    });
    const seen = [];
    server.openWindow("c-seq");
    for (let i = 0; i < 4; i += 1) seen.push(await raw(server.url, { path: "/v1/things" }));
    await server.closeWindow();
    expect(seen.map((row) => row.status)).toEqual([200, 201, 202, 202]);
    expect(seen[0]!.headers["content-type"]).toBe("application/json");
    expect(seen[1]!.body.toString()).toBe("two");
    const recorded = server.exchanges();
    expect(recorded.map((row) => row.seq)).toEqual([0, 1, 2, 3]);
    expect(recorded.map((row) => row.attempt)).toEqual([0, 1, 2, 3]);
    expect(recorded.map((row) => row.response?.status)).toEqual([200, 201, 202, 202]);
    expect(bodyJson(recorded[2]!.response!)).toEqual({ ok: true, value: { n: 3 } });
    expect(header(recorded[0]!.response!, "Content-Length")).toBe("7");
  });

  it("matches on method, path pattern, query, header and body, and records the request as sent", async () => {
    server.load({
      steps: [
        { id: "by-body", match: { method: "POST", pathPattern: "^/v1/orders/[^/]+/items$", bodyContains: "\"sku\":\"A\"" }, respond: [{ status: 201, body: { json: { ok: "body" } } }] },
        { id: "by-query", match: { method: "GET", path: "/v1/orders", query: { limit: "^2$" }, header: { "x-tenant": "^t-" } }, respond: [{ status: 200, body: { json: { ok: "query" } } }] },
      ],
    });
    server.openWindow("c-match");
    const posted = await raw(server.url, { method: "POST", path: "/v1/orders/o%2F1/items", body: JSON.stringify({ sku: "A" }), headers: { "content-type": "application/json", "X-Trace": "a" } });
    const listed = await raw(server.url, { path: "/v1/orders?limit=2&limit=9", headers: { "x-tenant": "t-1" } });
    const missed = await raw(server.url, { path: "/v1/orders?limit=3", headers: { "x-tenant": "t-1" } });
    expect([posted.status, listed.status, missed.status]).toEqual([201, 200, 501]);
    const [first, second, third] = await server.closeWindow();
    expect(first!.stepId).toBe("by-body");
    expect(first!.request.path).toBe("/v1/orders/o%2F1/items");
    expect(bodyText(first!.request)).toBe("{\"sku\":\"A\"}");
    expect(first!.request.bodyBytes).toBe(11);
    expect(header(first!.request, "x-trace")).toBe("a");
    expect(first!.request.headers.every(([name]) => name === name.toLowerCase())).toBe(true);
    expect(second!.stepId).toBe("by-query");
    expect(second!.request.query).toBe("limit=2&limit=9");
    expect(third!.stepIndex).toBe(-1);
    expect(headers(third!.response!, "x-wirekit-unmatched")).toEqual(["1"]);
  });

  it("answers unmatched requests with the fallback and lists them", async () => {
    server.load({ steps: [] });
    const defaulted = await raw(server.url, { path: "/nothing" });
    expect(defaulted.status).toBe(501);
    expect(defaulted.headers["x-wirekit-unmatched"]).toBe("1");
    expect(defaulted.body.length).toBe(0);
    server.load({ steps: [], fallback: { status: 404, body: { json: { error: "nope" } } } });
    const custom = await raw(server.url, { path: "/still-nothing" });
    expect(custom.status).toBe(404);
    expect(server.unmatched().map((row) => row.request.path)).toEqual(["/nothing", "/still-nothing"]);
  });

  it("stops a step after `times` and falls through to the next step", async () => {
    server.load({
      steps: [
        { match: { path: "/x" }, respond: [{ status: 429, headers: { "retry-after": "0" } }], times: 2 },
        { match: { path: "/x" }, respond: [{ status: 200, body: { json: "ok" } }] },
      ],
    });
    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await raw(server.url, { path: "/x" })).status);
    expect(statuses).toEqual([429, 429, 200]);
    expect(server.exchanges().map((row) => row.stepIndex)).toEqual([0, 0, 1]);
  });

  it("delays the first byte by the step and response delays, and streams SSE events", async () => {
    server.load({
      steps: [
        { match: { path: "/slow" }, delayMs: 60, respond: [{ status: 200, delayMs: 60, body: { empty: true } }] },
        { match: { path: "/events" }, respond: [{ status: 200, body: { sse: [{ event: "a", data: "one", id: "1" }, { data: "two\nlines", delayMs: 40 }] } }] },
      ],
    });
    const started = Date.now();
    await raw(server.url, { path: "/slow" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(110);
    server.openWindow("c-sse");
    const events = await raw(server.url, { path: "/events" });
    const [streamed] = await server.closeWindow();
    expect(events.headers["content-type"]).toBe("text/event-stream");
    expect(events.body.toString()).toBe("id: 1\nevent: a\ndata: one\n\ndata: two\ndata: lines\n\n");
    expect(bodyText(streamed!.response!)).toBe(events.body.toString());
  });

  it("answers a body over the limit with 413 and records it cut, with the full byte count", async () => {
    const small = await startRecordingServer({ maxBodyBytes: 16 });
    try {
      small.load({ steps: [{ match: {}, respond: [{ status: 200 }] }] });
      const payload = "x".repeat(100);
      small.openWindow("c-413");
      const answered = await raw(small.url, { method: "POST", path: "/upload", body: payload });
      expect(answered.status).toBe(413);
      const [row] = await small.closeWindow();
      expect(row!.request.bodyBytes).toBe(100);
      expect(bodyText(row!.request)).toBe("x".repeat(16));
      expect(row!.stepIndex).toBe(-1);
      expect(header(row!.response!, "x-wirekit-too-large")).toBe("1");
      expect(small.unmatched()).toHaveLength(0);
    } finally {
      await small.close();
    }
  });
});

describe("recording server: faults", () => {
  it("reset destroys the socket before any byte, on attempt 0 only by default", async () => {
    server.load({ steps: [{ match: { path: "/r" }, fault: { kind: "reset" }, respond: [{ status: 200, body: { json: { ok: true } } }] }] });
    server.openWindow("c-r");
    const first = await raw(server.url, { path: "/r" });
    const second = await raw(server.url, { path: "/r" });
    await server.closeWindow();
    expect(first.status).toBeUndefined();
    expect(first.error).toMatch(/ECONNRESET|socket hang up/);
    expect(second.status).toBe(200);
    const [a, b] = server.exchanges();
    expect(a!.fault).toBe("reset");
    expect(a!.response).toBeUndefined();
    expect(a!.clientAborted).toBe(false);
    expect(b!.fault).toBeUndefined();
    expect(b!.response?.status).toBe(200);
  });

  it("hang holds the request then drops it; a client that gives up first is recorded as aborted", async () => {
    server.load({ steps: [{ match: { path: "/h" }, fault: { kind: "hang", ms: 80 }, faultOn: [0, 1], respond: [{ status: 200 }] }] });
    const started = Date.now();
    const dropped = await raw(server.url, { path: "/h" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(70);
    expect(dropped.status).toBeUndefined();
    server.load({ steps: [{ match: { path: "/h" }, fault: { kind: "hang", ms: 5000 }, respond: [{ status: 200 }] }] });
    server.openWindow("c-h");
    const gaveUp = await raw(server.url, { path: "/h", timeoutMs: 50 });
    await server.closeWindow();
    expect(gaveUp.error).toMatch(/client-timeout|ECONNRESET/);
    const [a, b] = server.exchanges();
    expect(a!.fault).toBe("hang");
    expect(a!.clientAborted).toBe(false);
    expect(a!.durationMs).toBeGreaterThanOrEqual(70);
    expect(b!.fault).toBe("hang");
    expect(b!.clientAborted).toBe(true);
    expect(b!.durationMs).toBeLessThan(1000);
  });

  it("truncate sends headers and the first bytes, then closes", async () => {
    const body = { items: ["a".repeat(50), "b".repeat(50)] };
    server.load({ steps: [{ match: { path: "/t" }, fault: { kind: "truncate", afterBytes: 10 }, respond: [{ status: 200, body: { json: body } }] }] });
    server.openWindow("c-t");
    const cut = await raw(server.url, { path: "/t" });
    const [row] = await server.closeWindow();
    expect(cut.status).toBe(200);
    expect(Number(cut.headers["content-length"])).toBe(JSON.stringify(body).length);
    expect(cut.body.length).toBe(10);
    expect(cut.error).toBeDefined();
    expect(row!.fault).toBe("truncate");
    expect(row!.response?.bodyBytes).toBe(10);
    expect(bodyText(row!.response!)).toBe(JSON.stringify(body).slice(0, 10));
  });

  it("slow-body delivers the whole body in timed chunks", async () => {
    server.load({ steps: [{ match: { path: "/s" }, fault: { kind: "slow-body", chunkBytes: 4, intervalMs: 30 }, respond: [{ status: 200, body: { text: "0123456789ab" } }] }] });
    const started = Date.now();
    server.openWindow("c-s");
    const slow = await raw(server.url, { path: "/s" });
    const [row] = await server.closeWindow();
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
    expect(slow.body.toString()).toBe("0123456789ab");
    expect(slow.error).toBeUndefined();
    expect(row!.fault).toBe("slow-body");
    expect(bodyText(row!.response!)).toBe("0123456789ab");
    expect(row!.durationMs).toBeGreaterThanOrEqual(55);
  });

  it("applies a fault to the attempts in faultOn, counted per window", async () => {
    server.load({ steps: [{ match: { path: "/f" }, fault: { kind: "reset" }, faultOn: [1], respond: [{ status: 200 }] }] });
    server.openWindow("c-1");
    const one = await raw(server.url, { path: "/f" });
    const two = await raw(server.url, { path: "/f" });
    const w1 = await server.closeWindow();
    server.openWindow("c-2");
    const three = await raw(server.url, { path: "/f" });
    const w2 = await server.closeWindow();
    expect([one.status, two.status, three.status]).toEqual([200, undefined, 200]);
    expect(w1.map((row) => [row.attempt, row.fault ?? null])).toEqual([[0, null], [1, "reset"]]);
    expect(w2.map((row) => row.attempt)).toEqual([0]);
  });
});

describe("recording server: windows", () => {
  it("keeps two windows apart and leaves requests outside any window unmarked", async () => {
    server.load({ steps: [{ match: {}, respond: [{ status: 200 }] }] });
    await raw(server.url, { path: "/before" });
    server.openWindow("c-0001");
    expect(() => server.openWindow("c-0002")).toThrow(/still open/);
    await raw(server.url, { path: "/a1" });
    await raw(server.url, { path: "/a2" });
    const first = await server.closeWindow();
    server.openWindow("c-0002");
    await raw(server.url, { path: "/b1" });
    const second = await server.closeWindow();
    await raw(server.url, { path: "/after" });
    await expect(server.closeWindow()).rejects.toThrow(/no window/);
    expect(first.map((row) => [row.window, row.request.path])).toEqual([["c-0001", "/a1"], ["c-0001", "/a2"]]);
    expect(second.map((row) => [row.window, row.request.path, row.seq])).toEqual([["c-0002", "/b1", 3]]);
    const all = server.exchanges();
    expect(all.map((row) => row.window ?? null)).toEqual([null, "c-0001", "c-0001", "c-0002", null]);
    // Two workers on one server may both name a call c-0001; a window is the opening, not the name.
    server.openWindow("c-0001");
    await raw(server.url, { path: "/again" });
    const reused = await server.closeWindow();
    expect(reused.map((row) => row.request.path)).toEqual(["/again"]);
  });

  it("closeWindow waits for a request still in flight", async () => {
    server.load({ steps: [{ match: {}, delayMs: 100, respond: [{ status: 200, body: { text: "late" } }] }] });
    server.openWindow("c-wait");
    const pending = raw(server.url, { path: "/late" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const rows = await server.closeWindow();
    expect(rows).toHaveLength(1);
    expect(bodyText(rows[0]!.response!)).toBe("late");
    await pending;
  });

  it("reset clears exchanges, counters and script; close drops a hanging socket at once", async () => {
    server.load({ steps: [{ match: {}, respond: [{ status: 200 }, { status: 201 }] }] });
    await raw(server.url, { path: "/one" });
    server.reset();
    expect(server.exchanges()).toEqual([]);
    const after = await raw(server.url, { path: "/two" });
    expect(after.status).toBe(501);
    expect(server.exchanges()[0]!.seq).toBe(0);
    server.load({ steps: [{ match: {}, fault: { kind: "hang", ms: 60_000 }, respond: [{ status: 200 }] }] });
    const hanging = raw(server.url, { path: "/hang" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const started = Date.now();
    await server.close();
    expect(Date.now() - started).toBeLessThan(1000);
    expect((await hanging).status).toBeUndefined();
    server = await startRecordingServer();
  });
});

describe("recording server: responder", () => {
  it("answers unmatched requests from a stateful responder on the same socket and records them", async () => {
    let created = 0;
    const stateful = await startRecordingServer({
      responder: async (request) => {
        if (request.method === "POST" && request.path === "/items") {
          created += 1;
          return { status: 201, headers: { "x-count": String(created) }, body: { json: { id: created, sent: JSON.parse(Buffer.from(request.bodyBase64, "base64").toString("utf8")) } } };
        }
        if (request.path === "/boom") throw new Error("no such state");
        if (request.path === "/bad") return { status: 99 };
        return undefined;
      },
    });
    try {
      stateful.load({ steps: [{ match: { method: "GET", path: "/scripted" }, respond: [{ status: 200, body: { text: "step" } }] }] });
      const first = await raw(stateful.url, { method: "POST", path: "/items", body: JSON.stringify({ name: "a" }), headers: { "content-type": "application/json" } });
      const second = await raw(stateful.url, { method: "POST", path: "/items", body: JSON.stringify({ name: "b" }) });
      expect(first.status).toBe(201);
      expect(JSON.parse(first.body.toString())).toEqual({ id: 1, sent: { name: "a" } });
      expect(second.headers["x-count"]).toBe("2");
      // A script step still wins over the responder.
      expect((await raw(stateful.url, { path: "/scripted" })).body.toString()).toBe("step");
      // undefined falls through to the fallback; a throw or an invalid Respond answers 500 with the reason.
      expect((await raw(stateful.url, { path: "/nothing" })).status).toBe(501);
      const boom = await raw(stateful.url, { path: "/boom" });
      expect(boom.status).toBe(500);
      expect(boom.headers["x-wirekit-responder-error"]).toBe("1");
      expect(boom.body.toString()).toContain("no such state");
      expect((await raw(stateful.url, { path: "/bad" })).body.toString()).toContain("invalid Respond");
      const exchanges = stateful.exchanges();
      expect(exchanges.map((exchange) => exchange.stepIndex)).toEqual([RESPONDER_STEP, RESPONDER_STEP, 0, -1, RESPONDER_STEP, RESPONDER_STEP]);
      expect(bodyJson(exchanges[1]!.request)).toEqual({ ok: true, value: { name: "b" } });
      expect(stateful.unmatched().map((exchange) => exchange.request.path)).toEqual(["/nothing"]);
    } finally {
      await stateful.close();
    }
  });
});

describe("script validation", () => {
  it("accepts a well-formed script and names every problem in a bad one", () => {
    expect(validateScript({ steps: [{ match: { method: "GET" }, respond: [{ status: 200, body: { json: null } }] }] }).ok).toBe(true);
    const bad = validateScript({
      steps: [
        { match: { method: "get", pathPattern: "(", header: { "X-A": "a" } }, respond: [] },
        { match: {}, respond: [{ status: 700, body: { json: 1, text: "x" } }], fault: { kind: "melt" }, times: 0 },
        { match: {}, respond: [{ status: 200 }], faultOn: [0] },
      ],
      fallback: { status: "500" },
    });
    expect(bad.ok).toBe(false);
    const errors = bad.ok ? [] : bad.errors.join("\n");
    for (const expected of ["method", "pathPattern", "X-A", "respond: must be a non-empty", "status", "exactly one", "kind", "times", "faultOn: given without a fault", "fallback.status"]) {
      expect(errors).toContain(expected);
    }
    expect(() => server.load({ steps: [{ match: {}, respond: [] }] })).toThrow(/invalid wirekit script/);
  });
});

describe("recording server: an idle kept-alive connection", () => {
  // Node 26.7's fetch (undici 8.9) holds a request to an origin with an idle kept-alive socket until
  // two seconds before the server's keep-alive timeout runs out: with Node's default of 5 s, a retry
  // sent 1 s after a 429 reached the server 3 s after the first request. Measured on the wire, not
  // the SDK (the same with a bare fetch); Node 22 sends at once. The server's own timeout is what the
  // client reads, so it is kept at 2 s.
  it("receives a second fetch sent 1 s after the first within 1.5 s of the first", async () => {
    const started = Date.now();
    await (await fetch(`${server.url}/first`)).text();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await (await fetch(`${server.url}/second`)).text();
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
