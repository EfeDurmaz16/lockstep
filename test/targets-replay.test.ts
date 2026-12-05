import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { closeLedger, openLedger } from "../src/targets/ledger.js";
import { startProxy } from "../src/targets/proxy.js";
import { EXCHANGES_FILE, appendExchanges, exchangeLine, harRecords, parseExchangeLine, readExchanges, readRecording, replayFingerprint, replayTarget, type ReplayTarget } from "../src/targets/replay.js";
import type { EvidenceRecord, ProxySession, Target } from "../src/targets/types.js";
import type { WireRequest } from "../src/wirekit/exchange.js";
import type { Respond } from "../src/wirekit/script.js";
import { budget, tempDir, testRuntime } from "./fixtures/targets/harness.js";

// Record a Harbor run through the proxy, write it as exchanges.ndjson, then answer the same
// requests from the file. Real sockets on both sides; nothing is sent beyond loopback.

const harbor = openContract("examples/harbor/openapi.yaml");
const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** A small stateful Harbor: enough to make the same request answer differently over time, as a real API does. */
function harborApi(): Target {
  const customers: Array<{ id: string; email: string; name: string; created_at: string }> = [];
  const respond = (request: WireRequest): Respond => {
    const body = request.bodyBase64 ? (JSON.parse(Buffer.from(request.bodyBase64, "base64").toString("utf8")) as { email: string; name: string }) : undefined;
    if (request.path === "/v1/health") return { status: 200, body: { json: { status: "ok" } } };
    if (request.path === "/v1/customers" && request.method === "GET") return { status: 200, headers: { "x-total": String(customers.length) }, body: { json: { data: [...customers], has_more: false } } };
    if (request.path === "/v1/customers" && request.method === "POST" && body) {
      const made = { id: `cus_${customers.length + 1}`, email: body.email, name: body.name, created_at: "2026-11-25T00:00:00Z" };
      customers.push(made);
      return { status: 201, body: { json: made } };
    }
    const one = /^\/v1\/customers\/([^/]+)$/.exec(request.path);
    const found = one && customers.find((customer) => customer.id === one[1]);
    if (one && request.method === "GET") return found ? { status: 200, body: { json: found } } : { status: 404, body: { json: { error: { code: "not_found", message: "no such customer" } } } };
    return { status: 404, body: { json: { error: { code: "not_found", message: "no route" } } } };
  };
  return { spec: { kind: "stand-in" }, deterministic: true, writable: true, responseBlame: "standin", respond: async (request) => respond(request), health: async () => ({ ok: true, detail: "local" }), close: async () => {} };
}

interface Step {
  callId: string;
  method: string;
  path: string;
  body?: unknown;
}

const RUN: readonly Step[] = [
  { callId: "health", method: "GET", path: "/v1/health" },
  { callId: "list-empty", method: "GET", path: "/v1/customers?limit=2" },
  { callId: "create", method: "POST", path: "/v1/customers", body: { email: "ada@example.com", name: "Ada" } },
  { callId: "list-one", method: "GET", path: "/v1/customers?limit=2" },
  { callId: "get", method: "GET", path: "/v1/customers/cus_1" },
  { callId: "get-missing", method: "GET", path: "/v1/customers/cus_404" },
];

async function sessions(target: Target, subjects: readonly string[]): Promise<ProxySession[]> {
  const temp = tempDir("replay");
  const ledger = openLedger(join(temp.dir, "ledger"));
  const runtime = testRuntime(temp.dir);
  const shared = budget();
  const out: ProxySession[] = [];
  for (const subject of subjects) out.push(await startProxy({ target, contract: harbor, subject, ledger, budget: shared, runtime }));
  closers.push(...out.map((session) => () => session.close()), () => closeLedger(ledger), () => temp.remove());
  return out;
}

async function play(session: ProxySession, steps: readonly Step[]): Promise<{ records: EvidenceRecord[]; answers: Array<{ status: number; text: string }> }> {
  const records: EvidenceRecord[] = [];
  const answers: Array<{ status: number; text: string }> = [];
  for (const step of steps) {
    session.begin(step.callId);
    const response = await fetch(`${session.baseUrl}${step.path}`, {
      method: step.method,
      ...(step.body !== undefined ? { body: JSON.stringify(step.body), headers: { "content-type": "application/json" } } : {}),
    });
    answers.push({ status: response.status, text: await response.text() });
    records.push(...(await session.end()));
  }
  return { records, answers };
}

/** Records the run for two subjects, one after the other, and writes it to a fresh run directory. */
async function recorded(): Promise<{ runDir: string; answers: Map<string, Array<{ status: number; text: string }>> }> {
  const temp = tempDir("replay-run");
  closers.push(() => temp.remove());
  const runDir = join(temp.dir, "run");
  mkdirSync(runDir);
  const answers = new Map<string, Array<{ status: number; text: string }>>();
  const [ts, python] = await sessions(harborApi(), ["ts", "python"]);
  for (const session of [ts!, python!]) {
    const played = await play(session, RUN);
    answers.set(session.subject, played.answers);
    appendExchanges(join(runDir, EXCHANGES_FILE), played.records);
  }
  return { runDir, answers };
}

describe("exchanges.ndjson", () => {
  it("is one EvidenceRecord per line and reads back equal", async () => {
    const { runDir } = await recorded();
    const file = join(runDir, EXCHANGES_FILE);
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    expect(lines).toHaveLength(12);
    const records = readExchanges(file);
    expect(records.map((record) => `${record.subject} ${record.callId}`)).toEqual([...RUN.map((step) => `ts ${step.callId}`), ...RUN.map((step) => `python ${step.callId}`)]);
    expect(records.map(exchangeLine).join("")).toBe(readFileSync(file, "utf8"));
    expect(parseExchangeLine(lines[0]!)).toEqual(records[0]);
    expect(readRecording(runDir)).toEqual(records);
    expect(readRecording(file)).toEqual(records);
  });

  it("names the line that is not a record", () => {
    const temp = tempDir("replay-bad");
    closers.push(() => temp.remove());
    const file = join(temp.dir, EXCHANGES_FILE);
    writeFileSync(file, `${JSON.stringify({ subject: "ts", callId: "c", admitted: true, exchange: { seq: 0, request: { method: "GET", path: "/", query: "", headers: [], bodyBase64: "" } } })}\n\n{"subject":"ts"}\n`);
    expect(() => readExchanges(file)).toThrow(/exchanges\.ndjson:3: not an evidence record/);
    expect(() => readRecording(temp.dir)).toThrow(/:3:/);
    expect(() => readRecording(join(temp.dir, "nothing"))).toThrow(/no such run directory/);
    mkdirSync(join(temp.dir, "empty"));
    expect(() => readRecording(join(temp.dir, "empty"))).toThrow(/no exchanges\.ndjson/);
  });

  it("refuses to write a line that holds a registered secret, in the clear or inside a body", () => {
    const temp = tempDir("replay-guard");
    closers.push(() => temp.remove());
    const runtime = testRuntime(temp.dir);
    runtime.creds.add("TOKEN", "tok-secret-1234567890", { from: "env" });
    const file = join(temp.dir, EXCHANGES_FILE);
    const record = (headerValue: string, body: string): EvidenceRecord => ({
      subject: "ts",
      callId: "c1",
      admitted: true,
      exchange: { seq: 0, attempt: 0, stepIndex: -2, clientAborted: false, startedMs: 0, durationMs: 0, request: { method: "GET", path: "/x", query: "", headers: [["authorization", headerValue]], bodyBase64: Buffer.from(body).toString("base64"), bodyBytes: body.length, httpVersion: "1.1" } },
    });
    appendExchanges(file, [record("Bearer lsph_0123", "{}")], runtime.creds);
    expect(() => appendExchanges(file, [record("Bearer tok-secret-1234567890", "{}")], runtime.creds)).toThrow(/holds a credential/);
    expect(() => appendExchanges(file, [record("Bearer lsph_0123", "{}"), record("none", '{"echo":"tok-secret-1234567890"}')], runtime.creds)).toThrow(/holds a credential/);
    // Nothing of a refused batch is written.
    expect(readExchanges(file)).toHaveLength(1);
  });
});

describe("replayTarget from a run directory", () => {
  it("replays the recorded run with 0 misses and the same answers, per subject", async () => {
    const { runDir, answers } = await recorded();
    const replay = replayTarget({ kind: "replay", from: runDir, strict: true }, harbor);
    expect(replay.size).toBe(12);
    expect(replay.deterministic).toBe(true);
    expect(replay.writable).toBe(false);
    expect(await replay.health()).toMatchObject({ ok: true });
    // The other order of subjects than the recording: each subject still gets its own history.
    const [python, ts] = await sessions(replay, ["python", "ts"]);
    const again = new Map<string, Array<{ status: number; text: string }>>();
    for (const session of [python!, ts!]) again.set(session.subject, (await play(session, RUN)).answers);
    expect(replay.misses()).toEqual([]);
    expect(again.get("ts")).toEqual(answers.get("ts"));
    expect(again.get("python")).toEqual(answers.get("python"));
    // The recording is stateful: the same list request has two different answers, and ts and python saw different lists.
    expect(answers.get("ts")![1]!.text).not.toBe(answers.get("ts")![3]!.text);
    expect(answers.get("ts")![3]!.text).not.toBe(answers.get("python")![3]!.text);
  });

  it("answers each call with its own recorded answers, whatever order the calls ended in", async () => {
    // One subject, two calls with the same create: on the stand-in a subject's planted faults run on a second host
    // beside its cases, so these two calls can end in either order, and exchanges.ndjson is in the order calls ended.
    const create = { method: "POST", path: "/v1/customers", body: { email: "ada@example.com", name: "Ada" } };
    const steps: Step[] = [{ callId: "case:create", ...create }, { callId: "flow:create", ...create }, { callId: "flow:get", method: "GET", path: "/v1/customers/cus_2" }];
    const [ts] = await sessions(harborApi(), ["ts"]);
    const recordedRun = await play(ts!, steps);
    expect(recordedRun.answers.map((answer) => (JSON.parse(answer.text) as { id: string }).id)).toEqual(["cus_1", "cus_2", "cus_2"]);
    const temp = tempDir("replay-order");
    closers.push(() => temp.remove());
    // The flow ended first.
    const byCall = (callId: string): EvidenceRecord[] => recordedRun.records.filter((record) => record.callId === callId);
    appendExchanges(join(temp.dir, EXCHANGES_FILE), [...byCall("flow:create"), ...byCall("flow:get"), ...byCall("case:create")]);
    const replay = replayTarget({ kind: "replay", from: temp.dir, strict: true }, harbor);
    const [again] = await sessions(replay, ["ts"]);
    expect((await play(again!, steps)).answers).toEqual(recordedRun.answers);
    expect(replay.misses()).toEqual([]);
  });

  it("keeps the recorded headers and status", async () => {
    const { runDir } = await recorded();
    const replay = replayTarget({ kind: "replay", from: runDir, strict: true }, harbor);
    const [ts] = await sessions(replay, ["ts"]);
    ts!.begin("c1");
    const list = await fetch(`${ts!.baseUrl}/v1/customers?limit=2`);
    await list.text();
    const missing = await fetch(`${ts!.baseUrl}/v1/customers/cus_404`);
    await missing.text();
    await ts!.end();
    expect(list.headers.get("x-total")).toBe("0");
    expect(list.headers.get("content-type")).toBe("application/json");
    expect(missing.status).toBe(404);
  });

  it("answers a changed request with 599 replay-miss and its fingerprint, and counts it", async () => {
    const { runDir } = await recorded();
    const replay = replayTarget({ kind: "replay", from: runDir, strict: true }, harbor);
    const [ts] = await sessions(replay, ["ts"]);
    const changed: Step[] = [
      { callId: "other-query", method: "GET", path: "/v1/customers?limit=3" },
      { callId: "other-body", method: "POST", path: "/v1/customers", body: { email: "ada@example.com", name: "Grace" } },
      { callId: "other-id", method: "GET", path: "/v1/customers/cus_2" },
      { callId: "other-method", method: "DELETE", path: "/v1/customers/cus_1" },
      { callId: "unrouted", method: "GET", path: "/v1/nothing" },
    ];
    ts!.begin("changed");
    const seen: Array<{ status: number; refused: string | null; fingerprint: string | null; body: { refused: string; "x-lockstep-fingerprint": string } }> = [];
    for (const step of changed) {
      const response = await fetch(`${ts!.baseUrl}${step.path}`, { method: step.method, ...(step.body !== undefined ? { body: JSON.stringify(step.body) } : {}) });
      seen.push({ status: response.status, refused: response.headers.get("x-lockstep-refused"), fingerprint: response.headers.get("x-lockstep-fingerprint"), body: (await response.json()) as never });
    }
    const records = await ts!.end();
    for (const got of seen) {
      expect(got.status).toBe(599);
      expect(got.refused).toBe("replay-miss");
      expect(got.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(got.body.refused).toBe("replay-miss");
    }
    expect(new Set(seen.map((got) => got.fingerprint)).size).toBe(5);
    expect(replay.misses().map((miss) => [miss.subject, miss.method, miss.template, miss.fingerprint])).toEqual([
      ["ts", "GET", "/v1/customers", seen[0]!.fingerprint],
      ["ts", "POST", "/v1/customers", seen[1]!.fingerprint],
      ["ts", "GET", "/v1/customers/{id}", seen[2]!.fingerprint],
      // Harbor has no delete of a customer: with no operation to route to, the path itself is the template.
      ["ts", "DELETE", "/v1/customers/cus_1", seen[3]!.fingerprint],
      ["ts", "GET", "/v1/nothing", seen[4]!.fingerprint],
    ]);
    expect(records).toHaveLength(5);
    // A request that was recorded still hits.
    ts!.begin("still");
    expect((await fetch(`${ts!.baseUrl}/v1/health`)).status).toBe(200);
    await ts!.end();
    expect(replay.misses()).toHaveLength(5);
  });

  it("with strict false, falls back to method, template and query: another id and another body hit", async () => {
    const { runDir } = await recorded();
    const loose = replayTarget({ kind: "replay", from: runDir, strict: false }, harbor);
    const [ts] = await sessions(loose, ["ts"]);
    const played = await play(ts!, [
      { callId: "other-body", method: "POST", path: "/v1/customers", body: { email: "g@example.com", name: "Grace" } },
      { callId: "other-id", method: "GET", path: "/v1/customers/cus_9" },
      { callId: "other-query", method: "GET", path: "/v1/customers?limit=3" },
    ]);
    expect(played.answers.map((answer) => answer.status)).toEqual([201, 200, 599]);
    expect(loose.misses()).toHaveLength(1);
  });

  it("gives a subject the recording does not know the answers in recorded order, and repeats the last one", async () => {
    const { runDir } = await recorded();
    const replay = replayTarget({ kind: "replay", from: runDir, strict: true }, harbor);
    const [go] = await sessions(replay, ["go"]);
    const lists = (await play(go!, [1, 2, 3, 4, 5, 6].map((n) => ({ callId: `l${n}`, method: "GET", path: "/v1/customers?limit=2" })))).answers.map((answer) => (JSON.parse(answer.text) as { data: unknown[] }).data.length);
    // ts recorded [0, 1], then python [1, 2]; after the fourth the last answer repeats.
    expect(lists).toEqual([0, 1, 1, 2, 2, 2]);
  });

  it("does not replay what was never an answer: a refusal the proxy wrote, or an exchange with no response", () => {
    const temp = tempDir("replay-skip");
    closers.push(() => temp.remove());
    const request: WireRequest = { method: "GET", path: "/v1/health", query: "", headers: [], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1" };
    const base = { seq: 0, attempt: 0, stepIndex: -2, clientAborted: false, startedMs: 0, durationMs: 0, request };
    appendExchanges(join(temp.dir, EXCHANGES_FILE), [
      { subject: "ts", callId: "a", admitted: false, refusal: "budget", exchange: { ...base, response: { status: 599, headers: [["x-lockstep-refused", "budget"]], bodyBase64: "", bodyBytes: 0 } } },
      { subject: "ts", callId: "b", admitted: true, exchange: { ...base, fault: "reset" } },
    ]);
    const replay = replayTarget({ kind: "replay", from: temp.dir, strict: false }, harbor);
    expect(replay.size).toBe(0);
    return expect(replay.health()).resolves.toMatchObject({ ok: false });
  });
});

describe("replayFingerprint", () => {
  const request = (overrides: Partial<WireRequest>): Pick<WireRequest, "method" | "path" | "query" | "bodyBase64"> => ({ method: "GET", path: "/v1/customers", query: "", bodyBase64: "", ...overrides });
  const strict = (overrides: Partial<WireRequest>): string => replayFingerprint(harbor, request(overrides)).strict;

  it("does not depend on the order or the spelling of the query, the case of the method, or a trailing slash", () => {
    const one = strict({ query: "limit=2&email=a%40b.c" });
    expect(strict({ query: "email=a@b.c&limit=2" })).toBe(one);
    expect(strict({ method: "get", query: "limit=2&email=a%40b.c" })).toBe(one);
    expect(strict({ path: "/v1/customers/", query: "limit=2&email=a%40b.c" })).toBe(one);
    expect(strict({ query: "limit=2" })).not.toBe(one);
  });

  it("tells path values and bodies apart in strict, and not in loose", () => {
    const a = replayFingerprint(harbor, request({ path: "/v1/customers/cus_1" }));
    const b = replayFingerprint(harbor, request({ path: "/v1/customers/cus_2" }));
    expect(a.template).toBe("/v1/customers/{id}");
    expect(a.strict).not.toBe(b.strict);
    expect(a.loose).toBe(b.loose);
    const body = (text: string): string => Buffer.from(text).toString("base64");
    expect(strict({ method: "POST", bodyBase64: body("{}") })).not.toBe(strict({ method: "POST", bodyBase64: body("{ }") }));
  });

  it("reads a credential placeholder as its prefix, so a new run's placeholder still hits", () => {
    const old = "lsph_0123456789abcdef0123456789abcdef";
    const now = "lsph_fedcba9876543210fedcba9876543210";
    expect(strict({ query: `api_key=${old}` })).toBe(strict({ query: `api_key=${now}` }));
    const body = (token: string): string => Buffer.from(JSON.stringify({ token })).toString("base64");
    expect(strict({ method: "POST", bodyBase64: body(old) })).toBe(strict({ method: "POST", bodyBase64: body(now) }));
    expect(strict({ query: "api_key=real-key-1" })).not.toBe(strict({ query: "api_key=real-key-2" }));
  });
});

describe("replayTarget from a HAR file", () => {
  const har = {
    log: {
      version: "1.2",
      creator: { name: "lockstep record", version: "0" },
      entries: [
        {
          startedDateTime: "2026-11-25T00:00:00.000Z",
          time: 12,
          request: { method: "GET", url: "https://api.harbor.test/v1/customers/cus_7?expand=orders", httpVersion: "HTTP/1.1", cookies: [], headers: [{ name: "Authorization", value: "[REDACTED]" }, { name: ":authority", value: "api.harbor.test" }], queryString: [{ name: "expand", value: "orders" }], headersSize: -1, bodySize: 0 },
          response: { status: 200, statusText: "OK", httpVersion: "HTTP/1.1", cookies: [], headers: [{ name: "Content-Type", value: "application/json" }, { name: "X-Request-Id", value: "req_7" }], content: { size: 30, mimeType: "application/json", text: '{"id":"cus_7","name":"Grace"}' }, redirectURL: "", headersSize: -1, bodySize: 30 },
          cache: {},
          timings: { send: 0, wait: 12, receive: 0 },
        },
        {
          startedDateTime: "2026-11-25T00:00:01.000Z",
          time: 20,
          request: { method: "POST", url: "https://api.harbor.test/v1/customers", httpVersion: "HTTP/1.1", cookies: [], headers: [{ name: "content-type", value: "application/json" }], queryString: [], postData: { mimeType: "application/json", text: '{"email":"g@example.com","name":"Grace"}' }, headersSize: -1, bodySize: 40 },
          response: { status: 201, statusText: "", httpVersion: "HTTP/1.1", cookies: [], headers: [{ name: "content-type", value: "application/json" }], content: { size: 16, mimeType: "application/json", text: Buffer.from('{"id":"cus_8"}').toString("base64"), encoding: "base64" }, redirectURL: "", headersSize: -1, bodySize: 16 },
          cache: {},
          timings: { send: 0, wait: 20, receive: 0 },
        },
        { request: { method: "GET", url: "not a url" }, response: { status: 200 } },
        { request: { method: "GET", url: "https://api.harbor.test/v1/health" }, response: { status: 0 } },
      ],
    },
  };

  it("reads the entries it can use as records", () => {
    const records = harRecords(har);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ subject: "har", callId: "har-0", admitted: true });
    expect(records[0]!.exchange.request).toMatchObject({ method: "GET", path: "/v1/customers/cus_7", query: "expand=orders", headers: [["authorization", "[REDACTED]"]] });
    expect(Buffer.from(records[1]!.exchange.response!.bodyBase64, "base64").toString()).toBe('{"id":"cus_8"}');
    expect(() => harRecords({ entries: [] })).toThrow(/not a HAR document/);
  });

  it("accepts the file as a recording and answers from it", async () => {
    const temp = tempDir("replay-har");
    closers.push(() => temp.remove());
    const file = join(temp.dir, "session.har");
    writeFileSync(file, JSON.stringify(har, null, 2));
    const replay: ReplayTarget = replayTarget({ kind: "replay", from: file, strict: true }, harbor);
    expect(replay.size).toBe(2);
    const [ts] = await sessions(replay, ["ts"]);
    ts!.begin("c1");
    const got = await fetch(`${ts!.baseUrl}/v1/customers/cus_7?expand=orders`, { headers: { authorization: "Bearer anything" } });
    const made = await fetch(`${ts!.baseUrl}/v1/customers`, { method: "POST", body: '{"email":"g@example.com","name":"Grace"}' });
    const miss = await fetch(`${ts!.baseUrl}/v1/customers/cus_7`);
    const answers = [await got.text(), await made.text(), await miss.text()];
    await ts!.end();
    expect(got.status).toBe(200);
    expect(got.headers.get("x-request-id")).toBe("req_7");
    expect(answers[0]).toBe('{"id":"cus_7","name":"Grace"}');
    expect(made.status).toBe(201);
    expect(answers[1]).toBe('{"id":"cus_8"}');
    expect(miss.status).toBe(599);
    expect(replay.misses()).toHaveLength(1);
  });

  it("refuses a file that is neither", () => {
    const temp = tempDir("replay-not");
    closers.push(() => temp.remove());
    const file = join(temp.dir, "broken.har");
    writeFileSync(file, "{ not json");
    expect(() => replayTarget({ kind: "replay", from: file, strict: true }, harbor)).toThrow(/not JSON/);
  });
});
