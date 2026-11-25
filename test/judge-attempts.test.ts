// The attempts judge on requests recorded from a real socket. The "client" below is the test's own
// sender: each test spells out the retry behavior it plants, the recording server answers from a
// Script, and the judge reads only the recorded exchanges.
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attemptReport, judgeAttempts } from "../src/judge/attempts.js";
import type { RawIssue } from "../src/judge/types.js";
import type { Script } from "../src/wirekit/script.js";
import { context, op, recorder, subject, type ContextParts, type Recorder } from "./fixtures/judge/call/support.js";

const CREATE = "POST /v1/payments";
const CAPTURE = "POST /v1/payments/{id}/capture";
const GET = "GET /v1/payments/{id}";
const LIST = "GET /v1/payments";
const PAYMENT = { id: "pay_1", amount: 1200, currency: "usd", status: "pending" };

let rec: Recorder;
beforeAll(async () => {
  rec = await recorder();
});
afterAll(async () => {
  await rec.server.close();
});

interface Send {
  method: string;
  path: string;
  body?: unknown;
  key?: string;
  /** Wait this long before the request. */
  waitMs?: number;
}

/**
 * Sends the requests one after another, each on its own connection (an idle keep-alive socket
 * makes the next request late by seconds, which would hide a retry that came too soon), and
 * never throws on a reset socket.
 */
function sender(sends: readonly Send[]): (baseUrl: string) => Promise<void> {
  return async (baseUrl) => {
    for (const send of sends) {
      if (send.waitMs) await new Promise((resolve) => setTimeout(resolve, send.waitMs));
      const body = send.body === undefined ? undefined : JSON.stringify(send.body);
      await new Promise<void>((resolve) => {
        const req = request(`${baseUrl}${send.path}`, {
          method: send.method,
          agent: false,
          headers: { ...(body === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(body) }), ...(send.key ? { "idempotency-key": send.key } : {}) },
        }, (response) => {
          response.resume();
          response.on("end", resolve);
          response.on("error", () => resolve());
        });
        // a planted reset
        req.on("error", () => resolve());
        req.end(body);
      });
    }
  };
}

const ok = (status: number): Script["steps"][number]["respond"][number] => ({ status, body: { json: PAYMENT } });
const fail = (status: number, headers?: Record<string, string>): Script["steps"][number]["respond"][number] => ({ status, ...(headers ? { headers } : {}), body: { json: { message: "no" } } });

async function run(operationKey: string, script: Script, sends: readonly Send[], parts: Omit<ContextParts, "operationKey"> = {}): Promise<RawIssue[]> {
  const records = await rec.record(script, sender(sends));
  expect(records).toHaveLength(sends.length);
  const report = attemptReport(records, op(operationKey));
  const ctx = context({ operationKey, maxAttempts: 1, ...parts });
  const issues = judgeAttempts(report, ctx);
  // Purity: the same records judged again give the same report and the same issues.
  expect(attemptReport(records, op(operationKey))).toEqual(report);
  expect(judgeAttempts(report, ctx)).toEqual(issues);
  return issues;
}
const codes = (issues: readonly RawIssue[]): string[] => issues.map((issue) => issue.code);

const createBody = { amount: 1200, currency: "usd" };
const post = (extra: Partial<Send> = {}): Send => ({ method: "POST", path: "/v1/payments", body: createBody, ...extra });
const get: Send = { method: "GET", path: "/v1/payments/pay_1" };

describe("attemptReport", () => {
  it("lists every request of the window with status, fault, key and body hash, and the gap after a Retry-After", async () => {
    const script: Script = { steps: [{ match: { method: "POST", path: "/v1/payments" }, respond: [fail(429, { "retry-after": "0.2" }), ok(201)] }] };
    const records = await rec.record(script, sender([post({ key: "k1" }), post({ key: "k1", waitMs: 250 })]));
    const report = attemptReport(records, op(CREATE));
    expect(report.operationKey).toBe(CREATE);
    expect(report.unsafe).toBe(true);
    expect(report.attempts.map((attempt) => [attempt.n, attempt.method, attempt.path, attempt.status, attempt.idempotencyKey])).toEqual([
      [1, "POST", "/v1/payments", 429, "k1"],
      [2, "POST", "/v1/payments", 201, "k1"],
    ]);
    expect(report.attempts[0]!.bodySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(report.attempts[0]!.bodySha256).toBe(report.attempts[1]!.bodySha256);
    expect(report.attempts[1]!.seq).toBeGreaterThan(report.attempts[0]!.seq);
    expect(report.retryAfter?.askedS).toBe(0.2);
    expect(report.retryAfter!.waitedMs).toBeGreaterThanOrEqual(200);
    expect(report.retryAfter!.waitedMs).toBeLessThan(2_000);
  });

  it("records a reset as a fault with no status, and a safe operation as not unsafe", async () => {
    const script: Script = { steps: [{ match: { method: "GET" }, respond: [ok(200)], fault: { kind: "reset" }, faultOn: [0] }] };
    const records = await rec.record(script, sender([get, get]));
    const report = attemptReport(records, op(GET));
    expect(report.unsafe).toBe(false);
    expect(report.attempts.map((attempt) => [attempt.status, attempt.fault, attempt.idempotencyKey])).toEqual([[undefined, "reset", undefined], [200, undefined, undefined]]);
    expect(report.retryAfter).toBeUndefined();
  });
});

describe("judgeAttempts: clean calls", () => {
  it("a single send raises nothing, in both idempotency modes", async () => {
    const script: Script = { steps: [{ match: { method: "POST" }, respond: [ok(201)] }] };
    expect(await run(CREATE, script, [post()])).toEqual([]);
    expect(await run(CREATE, script, [post({ key: "k1" })], { subject: subject({ idempotency: "when-declared" }) })).toEqual([]);
  });

  it("a keyed retry after 429 that waits for Retry-After raises nothing", async () => {
    const script: Script = { steps: [{ match: { method: "POST" }, respond: [fail(429, { "retry-after": "1" }), ok(201)] }] };
    const sends = [post({ key: "k1" }), post({ key: "k1", waitMs: 1_000 })];
    const records = await rec.record(script, sender(sends));
    const report = attemptReport(records, op(CREATE));
    expect(report.attempts.map((attempt) => attempt.status)).toEqual([429, 201]);
    expect(judgeAttempts(report, context({ operationKey: CREATE, maxAttempts: 1, subject: subject({ idempotency: "when-declared" }), options: { maxRetries: 2 } }))).toEqual([]);
    // never mode: the caller passed the key itself, so the repeat is safe there too.
    expect(judgeAttempts(report, context({ operationKey: CREATE, maxAttempts: 1, options: { maxRetries: 2, idempotencyKey: "k1" } }))).toEqual([]);
  });

  it("a safe call retried through two 503s inside maxRetries raises nothing", async () => {
    const script: Script = { steps: [{ match: { method: "GET" }, respond: [fail(503), fail(503), ok(200)] }] };
    expect(await run(GET, script, [get, get, get], { options: { maxRetries: 2 } })).toEqual([]);
  });

  it("three pages of an iterate call are not repeats", async () => {
    const page = (cursor: string | null) => ({ status: 200, body: { json: { data: [PAYMENT], has_more: cursor !== null, next_cursor: cursor } } });
    const script: Script = { steps: [{ match: { method: "GET", path: "/v1/payments" }, respond: [page("a"), page("b"), page(null)] }] };
    const sends = [{ method: "GET", path: "/v1/payments" }, { method: "GET", path: "/v1/payments?cursor=a" }, { method: "GET", path: "/v1/payments?cursor=b" }];
    expect(await run(LIST, script, sends, { mode: "iterate", maxAttempts: 3, options: { maxRetries: 0 } })).toEqual([]);
  });

  it("pages sent with POST carry their own body and key: the next page is not a changed body or an unstable key", async () => {
    const script: Script = { steps: [{ match: { method: "POST" }, respond: [ok(201)] }] };
    const sends = [post({ key: "k1", body: { amount: 1, currency: "usd" } }), post({ key: "k2", body: { amount: 2, currency: "usd" } })];
    const paged = { mode: "iterate" as const, maxAttempts: 2, subject: subject({ idempotency: "when-declared" }), options: { maxRetries: 0 } };
    expect(await run(CREATE, script, sends, paged)).toEqual([]);
    // The same two requests as one plain call are a repeat with another key and another body.
    expect(codes(await run(CREATE, script, sends, { ...paged, mode: "call", maxAttempts: 1 }))).toEqual(["LS-ATT-KEY-UNSTABLE", "LS-ATT-TOO-MANY", "LS-ATT-BODY-CHANGED"]);
  });
});

describe("judgeAttempts: one fixture per code", () => {
  it("double POST with no fault and no key (payment class double-post): LS-ATT-UNSAFE-REPEATED", async () => {
    const script: Script = { steps: [{ match: { method: "POST", path: "/v1/payments/pay_1/capture" }, respond: [ok(200)] }] };
    const capture: Send = { method: "POST", path: "/v1/payments/pay_1/capture", body: { amount: 1200 } };
    const issues = await run(CAPTURE, script, [capture, capture]);
    expect(codes(issues)).toEqual(["LS-ATT-UNSAFE-REPEATED"]);
    expect(issues[0]).toMatchObject({ kind: "double-post", stage: "attempts", side: "request", operationKey: CAPTURE, at: { in: "attempts" } });
    expect(issues[0]!.observed).toContain("2 POST requests");
    expect(issues[0]!.expected).not.toBe(issues[0]!.observed);
    // The second request is the one named.
    expect(issues[0]!.exchange).toBeTypeOf("number");
    // A flow step (no case) allows one request as well.
    const records = await rec.record(script, sender([capture, capture]));
    expect(codes(judgeAttempts(attemptReport(records, op(CAPTURE)), context({ operationKey: CAPTURE })))).toEqual(["LS-ATT-UNSAFE-REPEATED"]);
    // The same double send on a live target is the same defect.
    expect(codes(judgeAttempts(attemptReport(records, op(CAPTURE)), context({ operationKey: CAPTURE, target: "live" })))).toEqual(["LS-ATT-UNSAFE-REPEATED"]);
  });

  it("an unkeyed POST retried after a 503 in never mode: LS-ATT-UNSAFE-REPEATED", async () => {
    const script: Script = { steps: [{ match: { method: "POST" }, respond: [fail(503), ok(201)] }] };
    expect(codes(await run(CREATE, script, [post(), post()], { options: { maxRetries: 2 } }))).toEqual(["LS-ATT-UNSAFE-REPEATED"]);
  });

  it("when-declared mode, the declared key header not sent: LS-ATT-KEY-MISSING", async () => {
    const script: Script = { steps: [{ match: { method: "POST" }, respond: [ok(201)] }] };
    const issues = await run(CREATE, script, [post()], { subject: subject({ idempotency: "when-declared" }) });
    expect(codes(issues)).toEqual(["LS-ATT-KEY-MISSING"]);
    expect(issues[0]!.at).toEqual({ in: "attempts", name: "idempotency-key" });
    // never mode does not expect a minted key.
    expect(await run(CREATE, script, [post()])).toEqual([]);
    // An operation that declares no key header is not asked for one.
    const capture: Send = { method: "POST", path: "/v1/payments/pay_1/capture", body: {} };
    expect(await run(CAPTURE, script, [capture], { subject: subject({ idempotency: "when-declared" }) })).toEqual([]);
  });

  it("keys differing across attempts: LS-ATT-KEY-UNSTABLE", async () => {
    const script: Script = { steps: [{ match: { method: "POST" }, respond: [fail(503), ok(201)] }] };
    const issues = await run(CREATE, script, [post({ key: "k1" }), post({ key: "k2" })], { subject: subject({ idempotency: "when-declared" }), options: { maxRetries: 2 } });
    expect(codes(issues)).toEqual(["LS-ATT-KEY-UNSTABLE"]);
    expect(issues[0]!.observed).not.toContain("k2");
  });

  it("503 answered and never tried again although retries are on: LS-ATT-NO-RETRY", async () => {
    const script: Script = { steps: [{ match: { method: "GET" }, respond: [fail(503), ok(200)] }] };
    expect(codes(await run(GET, script, [get], { options: { maxRetries: 2 } }))).toEqual(["LS-ATT-NO-RETRY"]);
    // Retries switched off, or an unkeyed unsafe call: one attempt is right.
    expect(await run(GET, script, [get], { options: { maxRetries: 0 } })).toEqual([]);
    expect(await run(CREATE, { steps: [{ match: { method: "POST" }, respond: [fail(503)] }] }, [post()], { options: { maxRetries: 2 } })).toEqual([]);
    // Not judged on a live target.
    expect(await run(GET, script, [get], { options: { maxRetries: 2 }, target: "live" })).toEqual([]);
  });

  it("a 404 sent again: LS-ATT-RETRIED-4XX; 408, 409 and 429 may be retried", async () => {
    const script = (status: number): Script => ({ steps: [{ match: { method: "GET" }, respond: [fail(status), ok(200)] }] });
    const issues = await run(GET, script(404), [get, get], { options: { maxRetries: 2 } });
    expect(codes(issues)).toEqual(["LS-ATT-RETRIED-4XX"]);
    expect(issues[0]!.at).toEqual({ in: "attempts", name: "404" });
    for (const status of [400, 401, 403, 422]) expect(codes(await run(GET, script(status), [get, get], { options: { maxRetries: 2 } }))).toEqual(["LS-ATT-RETRIED-4XX"]);
    for (const status of [408, 409, 429, 500, 503]) expect(await run(GET, script(status), [get, get], { options: { maxRetries: 2 } })).toEqual([]);
  });

  it("429 with Retry-After 1 retried at once: LS-ATT-RETRY-AFTER-IGNORED", async () => {
    const script: Script = { steps: [{ match: { method: "GET" }, respond: [fail(429, { "retry-after": "1" }), ok(200)] }] };
    const issues = await run(GET, script, [get, get], { options: { maxRetries: 2 } });
    expect(codes(issues)).toEqual(["LS-ATT-RETRY-AFTER-IGNORED"]);
    expect(issues[0]!.expected).toContain("800 ms");
    // 0.8 x S is the line: a wait of 0.9 s after "Retry-After: 1" passes.
    const records = await rec.record(script, sender([get, { ...get, waitMs: 900 }]));
    const report = attemptReport(records, op(GET));
    expect(report.retryAfter!.waitedMs).toBeGreaterThanOrEqual(880);
    expect(report.retryAfter!.waitedMs).toBeLessThan(1_400);
    const ctx = context({ operationKey: GET, maxAttempts: 1, options: { maxRetries: 2 } });
    expect(judgeAttempts(report, ctx)).toEqual([]);
    // The line itself, on the same recorded report with the gap set by hand.
    expect(judgeAttempts({ ...report, retryAfter: { askedS: 1, waitedMs: 800 } }, ctx)).toEqual([]);
    expect(codes(judgeAttempts({ ...report, retryAfter: { askedS: 1, waitedMs: 799 } }, ctx))).toEqual(["LS-ATT-RETRY-AFTER-IGNORED"]);
    // Not judged on a live target.
    expect(judgeAttempts({ ...report, retryAfter: { askedS: 1, waitedMs: 0 } }, context({ operationKey: GET, maxAttempts: 1, options: { maxRetries: 2 }, target: "live" }))).toEqual([]);
  });

  it("503 twice with maxRetries 1 and a third attempt: LS-ATT-TOO-MANY", async () => {
    const script: Script = { steps: [{ match: { method: "GET" }, respond: [fail(503), fail(503), ok(200)] }] };
    const issues = await run(GET, script, [get, get, get], { options: { maxRetries: 1 } });
    expect(codes(issues)).toEqual(["LS-ATT-TOO-MANY"]);
    expect(issues[0]!.observed).toBe("3 attempts");
  });

  it("the body changed between attempts of one keyed call: LS-ATT-BODY-CHANGED", async () => {
    const script: Script = { steps: [{ match: { method: "POST" }, respond: [fail(503), ok(201)] }] };
    const issues = await run(CREATE, script, [post({ key: "k1" }), post({ key: "k1", body: { amount: 1300, currency: "usd" } })], { subject: subject({ idempotency: "when-declared" }), options: { maxRetries: 2 } });
    expect(codes(issues)).toEqual(["LS-ATT-BODY-CHANGED"]);
    expect(issues[0]!.at).toEqual({ in: "body" });
    expect(issues[0]!.expected).not.toBe(issues[0]!.observed);
  });

  it("a reset then a correct keyed retry is clean; the same retry with no second attempt is LS-ATT-NO-RETRY", async () => {
    const script: Script = { steps: [{ match: { method: "POST" }, respond: [ok(201)], fault: { kind: "reset" }, faultOn: [0] }] };
    const keyed = { subject: subject({ idempotency: "when-declared" as const }), options: { maxRetries: 2 } };
    expect(await run(CREATE, script, [post({ key: "k1" }), post({ key: "k1" })], keyed)).toEqual([]);
    expect(codes(await run(CREATE, script, [post({ key: "k1" })], keyed))).toEqual(["LS-ATT-NO-RETRY"]);
  });
});

describe("judgeAttempts: edges", () => {
  it("an empty window raises nothing", () => {
    expect(judgeAttempts(attemptReport([], op(GET)), context({ operationKey: GET }))).toEqual([]);
  });

  it("an iterate call with no case has no known page count, so its count is not judged", async () => {
    const page = { status: 200, body: { json: { data: [], has_more: false } } };
    const script: Script = { steps: [{ match: { method: "GET" }, respond: [page] }] };
    const records = await rec.record(script, sender([{ method: "GET", path: "/v1/payments" }, { method: "GET", path: "/v1/payments" }]));
    expect(judgeAttempts(attemptReport(records, op(LIST)), context({ operationKey: LIST, mode: "iterate", options: { maxRetries: 0 } }))).toEqual([]);
  });

  it("a page retried after a 404 inside an iterate call is still LS-ATT-RETRIED-4XX", async () => {
    const page = { status: 200, body: { json: { data: [PAYMENT], has_more: false } } };
    const script: Script = { steps: [{ match: { method: "GET" }, respond: [page, fail(404), page] }] };
    const list: Send = { method: "GET", path: "/v1/payments" };
    expect(codes(await run(LIST, script, [list, list, list], { mode: "iterate", maxAttempts: 3, options: { maxRetries: 2 } }))).toEqual(["LS-ATT-RETRIED-4XX"]);
  });
});
