import { afterEach, describe, expect, it } from "vitest";
import { closeLedger, openLedger } from "../src/targets/ledger.js";
import { refusedReason } from "../src/targets/policy.js";
import { swapPlaceholders, startProxy } from "../src/targets/proxy.js";
import type { PlaceholderMap, ProxySession, ResponderInfo, SubjectId, Target } from "../src/targets/types.js";
import type { WireRequest } from "../src/wirekit/exchange.js";
import type { Fault, Respond } from "../src/wirekit/script.js";
import { budget, shopContract, tempDir, testRuntime } from "./fixtures/targets/harness.js";

// The session around a target that is not live (the stand-in and replay path): windows, scripts,
// the counters the proxy keeps itself, and the records `end` returns. The swap is tested as a
// pure function here and against a real upstream in targets-live.test.ts.

const contract = shopContract();
const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

type Seen = Array<{ request: WireRequest; info: ResponderInfo & { subject: SubjectId } }>;

/** A target that answers from a function. It stands where the stand-in will; it is a real Target on a real socket, not a mocked HTTP layer. */
function localTarget(answer: (request: WireRequest, info: ResponderInfo) => Respond | { fault: Fault }, seen: Seen = []): Target {
  return {
    spec: { kind: "stand-in" },
    deterministic: true,
    writable: true,
    responseBlame: "standin",
    async respond(request, info) {
      seen.push({ request, info });
      return answer(request, info);
    },
    health: async () => ({ ok: true, detail: "local" }),
    close: async () => {},
  };
}

async function session(target: Target, subject = "ts"): Promise<ProxySession> {
  const temp = tempDir("proxy");
  const ledger = openLedger(temp.dir);
  const made = await startProxy({ target, contract, subject, ledger, budget: budget(), runtime: testRuntime(temp.dir) });
  closers.push(() => made.close(), () => closeLedger(ledger), () => temp.remove());
  return made;
}

const get = async (url: string, init?: RequestInit): Promise<{ status: number; text: string; headers: Headers }> => {
  const response = await fetch(url, init);
  return { status: response.status, text: await response.text(), headers: response.headers };
};

describe("startProxy with a target that is not live", () => {
  it("points the subject at its own server plus the contract's base path, and hands requests to the target", async () => {
    const seen: Seen = [];
    const made = await session(localTarget(() => ({ status: 200, body: { json: { ok: true } } }), seen), "go");
    expect(made.subject).toBe("go");
    expect(made.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api$/);
    made.begin("call-1");
    const got = await get(`${made.baseUrl}/widgets?limit=1`);
    const records = await made.end();
    expect(got).toMatchObject({ status: 200, text: '{"ok":true}' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.request).toMatchObject({ method: "GET", path: "/api/widgets", query: "limit=1" });
    expect(seen[0]!.info).toEqual({ seq: 0, window: "call-1", attempt: 0, subject: "go" });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ subject: "go", callId: "call-1", admitted: true });
    expect(records[0]!.exchange.window).toBe("call-1");
    expect(records[0]!.exchange.response!.status).toBe(200);
    expect(records[0]!.rewritten).toBeUndefined();
    expect(made.refusals()).toEqual([]);
  });

  it("writes are not its business: no admission in front of a local target", async () => {
    const made = await session(localTarget(() => ({ status: 201, body: { json: { id: "w_1" } } })));
    made.begin("c1");
    expect((await get(`${made.baseUrl}/widgets`, { method: "POST", body: "{}" })).status).toBe(201);
    expect((await get(`${made.baseUrl}/widgets/w_1`, { method: "DELETE" })).status).toBe(201);
    const records = await made.end();
    expect(records.map((record) => record.admitted)).toEqual([true, true]);
  });

  it("counts attempts per method and path inside a call, and starts again in the next call", async () => {
    const seen: Seen = [];
    const made = await session(localTarget(() => ({ status: 200 }), seen));
    made.begin("c1");
    await get(`${made.baseUrl}/widgets`);
    await get(`${made.baseUrl}/widgets`);
    await get(`${made.baseUrl}/widgets/w_1`);
    await get(`${made.baseUrl}/widgets`, { method: "POST" });
    await get(`${made.baseUrl}/widgets`);
    await made.end();
    made.begin("c2");
    await get(`${made.baseUrl}/widgets`);
    await made.end();
    expect(seen.map((item) => [item.info.window, item.info.attempt, item.info.seq])).toEqual([["c1", 0, 0], ["c1", 1, 1], ["c1", 0, 2], ["c1", 0, 3], ["c1", 2, 4], ["c2", 0, 5]]);
  });

  it("lets a script step of the call win over the target", async () => {
    const seen: Seen = [];
    const made = await session(localTarget(() => ({ status: 200, body: { json: { from: "target" } } }), seen));
    made.begin("c1", { steps: [{ id: "scripted", match: { method: "GET", path: "/api/widgets" }, respond: [{ status: 503, body: { json: { from: "script" } } }], times: 1 }] });
    const first = await get(`${made.baseUrl}/widgets`);
    const second = await get(`${made.baseUrl}/widgets`);
    const records = await made.end();
    expect([first.status, second.status]).toEqual([503, 200]);
    expect(seen).toHaveLength(1);
    expect(records.map((record) => [record.exchange.stepId, record.exchange.stepIndex, record.admitted])).toEqual([["scripted", 0, true], [undefined, -2, true]]);
    // The script belongs to its call: the next call has none.
    made.begin("c2");
    expect((await get(`${made.baseUrl}/widgets`)).status).toBe(200);
    await made.end();
  });

  it("copies the case and the flow of the call onto every record", async () => {
    const made = await session(localTarget(() => ({ status: 200 })));
    made.begin("c1", undefined, { caseId: "GET /widgets#required-only", flow: { id: "widgets-lifecycle", step: 3 } });
    await get(`${made.baseUrl}/widgets`);
    await get(`${made.baseUrl}/widgets/w_1`);
    const records = await made.end();
    expect(records).toHaveLength(2);
    for (const record of records) expect(record).toMatchObject({ caseId: "GET /widgets#required-only", flow: { id: "widgets-lifecycle", step: 3 } });
    made.begin("c2");
    await get(`${made.baseUrl}/widgets`);
    const plain = (await made.end())[0]!;
    expect("caseId" in plain || "flow" in plain).toBe(false);
  });

  it("returns only the exchanges of the call that ended", async () => {
    const made = await session(localTarget(() => ({ status: 200 })));
    await get(`${made.baseUrl}/widgets`);
    made.begin("c1");
    await get(`${made.baseUrl}/widgets/w_1`);
    const first = await made.end();
    await get(`${made.baseUrl}/echo`);
    made.begin("c2");
    await get(`${made.baseUrl}/widgets/w_2`);
    const second = await made.end();
    expect(first.map((record) => record.exchange.request.path)).toEqual(["/api/widgets/w_1"]);
    expect(second.map((record) => record.exchange.request.path)).toEqual(["/api/widgets/w_2"]);
  });

  it("refuses to open a second call, or to end one that is not open", async () => {
    const made = await session(localTarget(() => ({ status: 200 })));
    await expect(made.end()).rejects.toThrow(/no open call/);
    made.begin("c1");
    expect(() => made.begin("c2")).toThrow(/while c1 is open/);
    await made.end();
  });

  it("answers 599 fault when a target asks for a wire fault, which a responder cannot produce", async () => {
    const made = await session(localTarget(() => ({ fault: { kind: "reset" } })));
    made.begin("c1");
    const got = await get(`${made.baseUrl}/widgets`);
    await made.end();
    expect(got.status).toBe(599);
    expect(got.headers.get("x-lockstep-refused")).toBe("fault");
  });

  it("answers 599, never the kernel's 500, when the target throws", async () => {
    const made = await session(localTarget(() => {
      throw new Error("boom");
    }));
    made.begin("c1");
    const got = await get(`${made.baseUrl}/widgets`);
    const records = await made.end();
    expect(got.status).toBe(599);
    expect(got.headers.get("x-wirekit-responder-error")).toBeNull();
    expect(got.text).toContain("boom");
    // The request was handed to the target, so it was admitted; the 599 says it was not answered.
    expect(records[0]!.admitted).toBe(true);
    expect(refusedReason(records[0]!.exchange)).toBe("network");
  });

  it("gives each subject its own server", async () => {
    const target = localTarget(() => ({ status: 200 }));
    const a = await session(target, "python");
    const b = await session(target, "python-async");
    expect(a.baseUrl).not.toBe(b.baseUrl);
    a.begin("c1");
    b.begin("c1");
    await get(`${a.baseUrl}/widgets`);
    expect(await b.end()).toEqual([]);
    expect(await a.end()).toHaveLength(1);
  });
});

describe("swapPlaceholders", () => {
  const P1 = "lsph_00000000000000000000000000000001";
  const P2 = "lsph_00000000000000000000000000000002";
  const SECRET = "s3cr3t-value";
  const request = (overrides: Partial<WireRequest>): WireRequest => ({ method: "GET", path: "/widgets", query: "", headers: [], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1", ...overrides });
  const map = (entries: Array<[string, PlaceholderMap extends ReadonlyMap<string, infer V> ? V : never]>): PlaceholderMap => new Map(entries);
  const bearer = map([[P1, { credential: "TOKEN", placements: [{ in: "header", name: "authorization", scheme: "bearer" }] }]]);
  const secretOf = (name: string): string => (name === "TOKEN" ? SECRET : `other-${name}`);

  it("swaps after Bearer, whatever the case of the scheme word and the header name", () => {
    const out = swapPlaceholders(request({ headers: [["Authorization", `bearer  ${P1}`], ["accept", "*/*"]] }), bearer, secretOf);
    expect(out.request.headers).toEqual([["Authorization", `bearer  ${SECRET}`], ["accept", "*/*"]]);
    expect(out.swapped).toEqual(["header:authorization"]);
    expect(out.unplaced).toEqual([]);
    expect(out.secrets).toEqual([[SECRET, P1]]);
  });

  it("does not touch the request it was given", () => {
    const original = request({ headers: [["authorization", `Bearer ${P1}`]], query: `k=${P1}` });
    const copy = structuredClone(original);
    swapPlaceholders(original, bearer, secretOf);
    expect(original).toEqual(copy);
  });

  it("swaps inside a Basic pair, in either half", () => {
    const basic = map([[P1, { credential: "TOKEN", placements: [{ in: "header", name: "authorization", scheme: "basic" }] }]]);
    const encode = (text: string): string => `Basic ${Buffer.from(text).toString("base64")}`;
    expect(swapPlaceholders(request({ headers: [["authorization", encode(`user:${P1}`)]] }), basic, secretOf).request.headers[0]![1]).toBe(encode(`user:${SECRET}`));
    expect(swapPlaceholders(request({ headers: [["authorization", encode(`${P1}:`)]] }), basic, secretOf).request.headers[0]![1]).toBe(encode(`${SECRET}:`));
    // A bearer token where basic is declared is not a named place.
    const wrong = swapPlaceholders(request({ headers: [["authorization", `Bearer ${P1}`]] }), basic, secretOf);
    expect(wrong.swapped).toEqual([]);
    expect(wrong.unplaced).toEqual(["header:authorization"]);
    expect(wrong.secrets).toEqual([]);
  });

  it("swaps a named query key and encodes the secret for the query", () => {
    const query = map([[P1, { credential: "ODD", placements: [{ in: "query", name: "api key" }] }]]);
    const out = swapPlaceholders(request({ query: `a=1&api%20key=${P1}&b=${P1}` }), query, () => "p&q=r s");
    expect(out.request.query).toBe(`a=1&api%20key=p%26q%3Dr%20s&b=${P1}`);
    expect(out.swapped).toEqual(["query:api key"]);
    expect(out.unplaced).toEqual(["query:b"]);
  });

  it("swaps a named cookie and leaves the others", () => {
    const cookie = map([[P1, { credential: "TOKEN", placements: [{ in: "cookie", name: "sid" }] }]]);
    const out = swapPlaceholders(request({ headers: [["cookie", `a=1; sid=${P1}; other=${P1}`]] }), cookie, secretOf);
    expect(out.request.headers).toEqual([["cookie", `a=1; sid=${SECRET}; other=${P1}`]]);
    expect(out.swapped).toEqual(["cookie:sid"]);
    expect(out.unplaced).toEqual(["cookie:other"]);
  });

  it("lists the path, the body and a Basic value in an unnamed place, and asks for no secret then", () => {
    let asked = 0;
    const out = swapPlaceholders(
      request({ path: `/widgets/${P1}`, headers: [["x-auth", `Basic ${Buffer.from(`u:${P1}`).toString("base64")}`]], bodyBase64: Buffer.from(`{"token":"${P1}"}`).toString("base64"), bodyBytes: 50 }),
      bearer,
      () => {
        asked += 1;
        return SECRET;
      },
    );
    expect(out.unplaced).toEqual(["body", "header:x-auth", "path"]);
    expect(out.swapped).toEqual([]);
    expect(asked).toBe(0);
    expect(JSON.stringify(out.request)).not.toContain(SECRET);
  });

  it("keeps two credentials apart", () => {
    const both = map([
      [P1, { credential: "TOKEN", placements: [{ in: "header", name: "authorization", scheme: "bearer" }] }],
      [P2, { credential: "KEY", placements: [{ in: "header", name: "x-api-key" }] }],
    ]);
    const out = swapPlaceholders(request({ headers: [["authorization", `Bearer ${P1}`], ["x-api-key", P2]] }), both, secretOf);
    expect(out.request.headers).toEqual([["authorization", `Bearer ${SECRET}`], ["x-api-key", "other-KEY"]]);
    // Each placeholder only at its own place: swapped the other way round, neither is replaced.
    const crossed = swapPlaceholders(request({ headers: [["authorization", `Bearer ${P2}`], ["x-api-key", P1]] }), both, secretOf);
    expect(crossed.swapped).toEqual([]);
    expect(crossed.unplaced).toEqual(["header:authorization", "header:x-api-key"]);
  });

  it("passes on what the credential store throws", () => {
    expect(() => swapPlaceholders(request({ headers: [["authorization", `Bearer ${P1}`]] }), bearer, () => {
      throw new Error("refused: wrong origin");
    })).toThrow(/wrong origin/);
  });

  it("changes nothing without a placeholder map entry", () => {
    const original = request({ headers: [["authorization", "Bearer real-looking-token"]], query: "a=1" });
    const out = swapPlaceholders(original, new Map(), secretOf);
    expect(out.request).toEqual(original);
    expect(out).toMatchObject({ swapped: [], unplaced: [], secrets: [] });
  });
});
