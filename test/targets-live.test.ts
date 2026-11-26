import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Contract } from "../src/contract/types.js";
import type { RuntimeContext } from "../src/runtime/context.js";
import { closeLedger, openLedger } from "../src/targets/ledger.js";
import { forwardHeaders, liveTarget, upstreamUrl } from "../src/targets/live.js";
import { refusedReason } from "../src/targets/policy.js";
import { makePlaceholders, startProxy } from "../src/targets/proxy.js";
import { appendExchanges, EXCHANGES_FILE } from "../src/targets/replay.js";
import type { BudgetState, EvidenceRecord, Ledger, PlaceholderMap, ProxySession, SafetyPolicy, Target } from "../src/targets/types.js";
import { startRecordingServer } from "../src/wirekit/server.js";
import { CANARY, budget, filesUnder, policy, sandbox, sent, shopContract, startUpstream, tempDir, testRuntime, type Upstream } from "./fixtures/targets/harness.js";

// The live target against a local "API": a kernel recording server on loopback. The subject is
// this test, calling the session's base URL over a real socket. Nothing leaves the machine.

const contract: Contract = shopContract();
const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface Rig {
  upstream: Upstream;
  runtime: RuntimeContext;
  runDir: string;
  ledger: Ledger;
  budget: BudgetState;
  target: Target;
  placeholders: PlaceholderMap;
  /** The placeholder of a scheme, as a subject would hold it. */
  placeholder(scheme: string): string;
  session(subject?: string, overrides?: { policy?: SafetyPolicy }): Promise<ProxySession>;
}

const SCHEMES = ["bearer", "basic", "headerKey", "queryKey", "cookieKey"];

async function rig(rules: SafetyPolicy, options: { fixedId?: string; elsewhere?: string; baseUrl?: string; credentialOrigin?: string } = {}): Promise<Rig> {
  const upstream = await startUpstream(options);
  const temp = tempDir("live");
  const runtime = testRuntime(temp.dir);
  runtime.creds.add("SHOP_TOKEN", CANARY, { from: "env", ...(options.credentialOrigin ? { origins: [options.credentialOrigin] } : {}) });
  const runDir = join(temp.dir, "run");
  const ledger = openLedger(runDir);
  const credentials = SCHEMES.map((scheme) => ({ scheme, env: "SHOP_TOKEN" }));
  const target = liveTarget({ kind: "live", baseUrl: options.baseUrl ?? upstream.baseUrl, policy: rules, credentials }, runtime);
  const placeholders = makePlaceholders(credentials, contract);
  const byScheme = new Map([...placeholders.keys()].map((key, index) => [SCHEMES[index]!, key]));
  const shared = budget();
  closers.push(() => upstream.close(), () => closeLedger(ledger), () => temp.remove());
  return {
    upstream,
    runtime,
    runDir,
    ledger,
    budget: shared,
    target,
    placeholders,
    placeholder: (scheme) => byScheme.get(scheme)!,
    async session(subject = "ts", overrides = {}) {
      const session = await startProxy({ target, contract, subject, ledger, budget: shared, runtime, placeholder: placeholders, ...(overrides.policy ? { policy: overrides.policy } : {}) });
      closers.push(() => session.close());
      return session;
    },
  };
}

/** One call: open a window, send one request as the subject, close the window. */
async function call(session: ProxySession, callId: string, method: string, path: string, init: { headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; headers: Headers; text: string; records: EvidenceRecord[] }> {
  session.begin(callId);
  const response = await fetch(`${session.baseUrl}${path}`, { method, headers: init.headers, body: init.body, redirect: "manual" });
  const text = await response.text();
  const records = await session.end();
  return { status: response.status, headers: response.headers, text, records };
}

const jsonBody = (name: string) => ({ headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });

describe("live target, read-only", () => {
  it("sends a read to the API under the base URL and hands the answer back", async () => {
    const it0 = await rig(policy());
    const session = await it0.session();
    expect(session.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api$/);
    const got = await call(session, "c1", "GET", "/widgets?limit=2");
    expect(got.status).toBe(200);
    expect(JSON.parse(got.text)).toEqual({ data: [] });
    expect(it0.upstream.seen()).toEqual(["GET /root/widgets"]);
    expect(it0.upstream.server.exchanges()[0]!.request.query).toBe("limit=2");
    expect(got.records).toHaveLength(1);
    expect(got.records[0]).toMatchObject({ subject: "ts", callId: "c1", admitted: true });
    expect(got.records[0]!.refusal).toBeUndefined();
    // What the subject sent is what is recorded: the path it used, with the session's base path.
    expect(got.records[0]!.exchange.request.path).toBe("/api/widgets");
    expect(it0.budget.sent).toBe(1);
  });

  it("never lets a refused write reach the API", async () => {
    const it0 = await rig(policy());
    const session = await it0.session();
    const post = await call(session, "c1", "POST", "/widgets", jsonBody("a"));
    const patch = await call(session, "c2", "PATCH", "/widgets/w_1", jsonBody("b"));
    const del = await call(session, "c3", "DELETE", "/widgets/w_1");
    for (const got of [post, patch, del]) {
      expect(got.status).toBe(599);
      expect(got.headers.get("x-lockstep-refused")).toBe("read-only");
      expect(got.records[0]).toMatchObject({ admitted: false, refusal: "read-only" });
      expect(refusedReason(got.records[0]!.exchange)).toBe("read-only");
    }
    expect(JSON.parse(post.text)).toMatchObject({ refused: "read-only" });
    expect(it0.upstream.server.exchanges()).toEqual([]);
    expect(it0.budget.sent).toBe(0);
    expect(session.refusals().map((item) => [item.callId, item.request.method, item.request.path, item.admission.reason])).toEqual([
      ["c1", "POST", "/api/widgets", "read-only"],
      ["c2", "PATCH", "/api/widgets/w_1", "read-only"],
      ["c3", "DELETE", "/api/widgets/w_1", "read-only"],
    ]);
  });

  it("refuses a side-effect GET, an unknown path and a path that walks out, and sends none of them", async () => {
    const it0 = await rig(policy());
    const session = await it0.session();
    expect((await call(session, "c1", "GET", "/reports/export")).headers.get("x-lockstep-refused")).toBe("side-effect-get");
    expect((await call(session, "c2", "GET", "/admin")).headers.get("x-lockstep-refused")).toBe("unrouted");
    expect((await call(session, "c3", "GET", "/widgets/%2e%2e")).headers.get("x-lockstep-refused")).toBe("unrouted");
    expect(it0.upstream.server.exchanges()).toEqual([]);
  });

  it("is refused by the runtime as well when only the proxy's policy was opened (two gates)", async () => {
    // The target was built read-only; the session is handed a sandbox policy. admit lets the POST through, PolicyFetch does not.
    const it0 = await rig(policy());
    const session = await it0.session("ts", { policy: sandbox() });
    const got = await call(session, "c1", "POST", "/widgets", jsonBody("a"));
    expect(got.status).toBe(599);
    expect(got.headers.get("x-lockstep-refused")).toBe("network");
    expect(got.text).toContain("read-only");
    expect(it0.upstream.server.exchanges()).toEqual([]);
  });

  it("does not send a request that arrives outside any call", async () => {
    const it0 = await rig(policy());
    const session = await it0.session();
    const response = await fetch(`${session.baseUrl}/widgets`);
    expect(response.status).toBe(599);
    expect(response.headers.get("x-lockstep-refused")).toBe("no-open-call");
    await response.text();
    expect(it0.upstream.server.exchanges()).toEqual([]);
  });

  it("does not forward an event stream, and does not follow a redirect", async () => {
    const elsewhere = await startRecordingServer();
    closers.push(() => elsewhere.close());
    const it0 = await rig(policy(), { elsewhere: elsewhere.url });
    const session = await it0.session();
    const stream = await call(session, "c1", "GET", "/events");
    expect(stream.status).toBe(599);
    expect(stream.headers.get("x-lockstep-refused")).toBe("streaming-live");
    expect(it0.upstream.server.exchanges()).toEqual([]);

    const moved = await call(session, "c2", "GET", "/widgets/moved");
    expect(moved.status).toBe(302);
    expect(moved.headers.get("location")).toBe(`${elsewhere.url}/stolen`);
    expect(elsewhere.exchanges()).toEqual([]);
  });

  it("drops Set-Cookie and keeps the API's other headers", async () => {
    const it0 = await rig(policy());
    const got = await call(await it0.session(), "c1", "GET", "/widgets");
    expect(got.headers.get("set-cookie")).toBeNull();
    expect(got.headers.get("x-request-id")).toBe("req_1");
    expect(got.headers.get("content-type")).toBe("application/json");
  });

  it("answers 599 network, and sends nothing, for a base URL the runtime will not reach", async () => {
    // Plain http to a host that is not loopback: PolicyFetch refuses before a socket opens.
    const it0 = await rig(policy(), { baseUrl: "http://api.shop.invalid/root" });
    const got = await call(await it0.session(), "c1", "GET", "/widgets");
    expect(got.status).toBe(599);
    expect(got.headers.get("x-lockstep-refused")).toBe("network");
    expect(it0.upstream.server.exchanges()).toEqual([]);
  });
});

describe("live target, sandbox-writes", () => {
  it("lets a write through to an allowed host and records what it created", async () => {
    const it0 = await rig(sandbox());
    const session = await it0.session();
    const got = await call(session, "c1", "POST", "/widgets", jsonBody("first"));
    expect(got.status).toBe(201);
    expect(JSON.parse(got.text)).toEqual({ id: "w_1", name: "first" });
    expect(it0.upstream.seen()).toEqual(["POST /root/widgets"]);
    expect(Buffer.from(it0.upstream.server.exchanges()[0]!.request.bodyBase64, "base64").toString()).toBe('{"name":"first"}');
    expect(it0.ledger.pending()).toEqual([
      { subject: "ts", flow: "c1", created: "POST /widgets", resource: "widgets", id: "w_1", remove: { operationKey: "DELETE /widgets/{id}", path: { id: "w_1" } }, createdSeq: 0 },
    ]);
    expect(it0.target.writable).toBe(true);
  });

  it("refuses the write when the host is not on the list", async () => {
    const it0 = await rig(sandbox({ hostAllow: ["api.example.com"] }));
    const got = await call(await it0.session(), "c1", "POST", "/widgets", jsonBody("a"));
    expect(got.headers.get("x-lockstep-refused")).toBe("host-not-allowed");
    expect(it0.upstream.server.exchanges()).toEqual([]);
    expect(it0.target.writable).toBe(false);
  });

  it("refuses to delete a resource the run did not create, and deletes its own", async () => {
    const it0 = await rig(sandbox());
    it0.upstream.widgets.set("w_theirs", { id: "w_theirs", name: "not ours" });
    const session = await it0.session();
    await call(session, "c1", "POST", "/widgets", jsonBody("ours"));

    const theirs = await call(session, "c2", "DELETE", "/widgets/w_theirs");
    expect(theirs.status).toBe(599);
    expect(theirs.headers.get("x-lockstep-refused")).toBe("not-own-resource");
    expect(theirs.records[0]).toMatchObject({ admitted: false, refusal: "not-own-resource" });
    expect(it0.upstream.seen()).toEqual(["POST /root/widgets"]);
    expect(it0.upstream.widgets.has("w_theirs")).toBe(true);

    const ours = await call(session, "c3", "DELETE", "/widgets/w_1");
    expect(ours.status).toBe(204);
    expect(it0.upstream.seen()).toEqual(["POST /root/widgets", "DELETE /root/widgets/w_1"]);
    expect(it0.ledger.pending()).toEqual([]);
    // Deleted once: it is no longer ours to delete.
    const again = await call(session, "c4", "DELETE", "/widgets/w_1");
    expect(again.headers.get("x-lockstep-refused")).toBe("not-own-resource");
  });

  it("refuses every delete when deletes is never", async () => {
    const it0 = await rig(sandbox({ deletes: "never" }));
    const session = await it0.session();
    await call(session, "c1", "POST", "/widgets", jsonBody("ours"));
    const got = await call(session, "c2", "DELETE", "/widgets/w_1");
    expect(got.headers.get("x-lockstep-refused")).toBe("not-own-resource");
    expect(it0.upstream.seen()).toEqual(["POST /root/widgets"]);
  });

  it("keeps one ledger entry per subject when the API hands every create the same id", async () => {
    const it0 = await rig(sandbox(), { fixedId: "cus_101" });
    for (const subject of ["ts", "python", "python-async"]) await call(await it0.session(subject), `create-${subject}`, "POST", "/widgets", jsonBody(subject));
    expect(it0.ledger.pending().map((entry) => [entry.subject, entry.id])).toEqual([["ts", "cus_101"], ["python", "cus_101"], ["python-async", "cus_101"]]);
  });

  it("reads the id from a Location header when the body has none, and tags the entry with the flow", async () => {
    const it0 = await rig(sandbox());
    const session = await it0.session();
    session.begin("c1", undefined, { caseId: "case-9", flow: { id: "flow-jobs", step: 2 } });
    const response = await fetch(`${session.baseUrl}/jobs`, { method: "POST" });
    await response.text();
    const records = await session.end();
    expect(response.status).toBe(202);
    expect(records[0]).toMatchObject({ caseId: "case-9", flow: { id: "flow-jobs", step: 2 }, admitted: true });
    expect(it0.ledger.pending()).toMatchObject([{ flow: "flow-jobs", created: "POST /jobs", resource: "jobs", id: "w_job", remove: { operationKey: "DELETE /widgets/{id}", path: { id: "w_job" } } }]);
  });
});

describe("live target, a ledger that cannot be written", () => {
  it("still hands back the answer of the create it could not record, then sends no further write", async () => {
    const it0 = await rig(sandbox());
    const broken: Ledger = { record: () => { throw new Error("disk full"); }, owns: () => false, pending: () => [], markRemoved: () => {} };
    const session = await startProxy({ target: it0.target, contract, subject: "ts", ledger: broken, budget: it0.budget, runtime: it0.runtime });
    closers.push(() => session.close());
    const first = await call(session, "c1", "POST", "/widgets", jsonBody("a"));
    expect(first.status).toBe(201);
    const second = await call(session, "c2", "POST", "/widgets", jsonBody("b"));
    expect(second.status).toBe(599);
    expect(second.headers.get("x-lockstep-refused")).toBe("ledger");
    expect(second.text).toContain("disk full");
    expect(second.records[0]!.admitted).toBe(false);
    expect((await call(session, "c3", "GET", "/widgets")).status).toBe(200);
    expect(it0.upstream.seen()).toEqual(["POST /root/widgets", "GET /root/widgets"]);
  });
});

describe("live target, budget and rate", () => {
  it("stops at maxRequests, across the sessions that share the budget", async () => {
    const it0 = await rig(policy({ budget: { maxRequests: 3, maxRps: 1000, maxWallMs: 600_000 } }));
    const ts = await it0.session("ts");
    const go = await it0.session("go");
    expect((await call(ts, "c1", "GET", "/widgets")).status).toBe(200);
    expect((await call(go, "c1", "GET", "/widgets")).status).toBe(200);
    expect((await call(ts, "c2", "GET", "/widgets")).status).toBe(200);
    const fourth = await call(go, "c2", "GET", "/widgets");
    expect(fourth.status).toBe(599);
    expect(fourth.headers.get("x-lockstep-refused")).toBe("budget");
    expect(fourth.records[0]).toMatchObject({ admitted: false, refusal: "budget" });
    expect(it0.upstream.server.exchanges()).toHaveLength(3);
    expect(it0.budget.sent).toBe(3);
  });

  it("stops when the wall clock is spent", async () => {
    const it0 = await rig(policy({ budget: { maxRequests: 50, maxRps: 1000, maxWallMs: 1000 } }));
    it0.budget.startedMs = Date.now() - 5000;
    const got = await call(await it0.session(), "c1", "GET", "/widgets");
    expect(got.headers.get("x-lockstep-refused")).toBe("budget");
    expect(it0.upstream.server.exchanges()).toEqual([]);
  });

  it("spaces sends 1000 / maxRps apart, also when they arrive together", async () => {
    const it0 = await rig(policy({ budget: { maxRequests: 50, maxRps: 5, maxWallMs: 600_000 } }));
    const session = await it0.session();
    session.begin("burst");
    const responses = await Promise.all([1, 2, 3, 4].map(() => fetch(`${session.baseUrl}/widgets`).then(async (response) => (await response.text(), response.status))));
    await session.end();
    expect(responses).toEqual([200, 200, 200, 200]);
    const arrivals = it0.upstream.server.exchanges().map((exchange) => exchange.startedMs);
    expect(arrivals).toHaveLength(4);
    // 200 ms slots; timers may fire a few ms early or late.
    for (let index = 1; index < arrivals.length; index += 1) expect(arrivals[index]! - arrivals[index - 1]!).toBeGreaterThan(170);
    expect(arrivals[3]! - arrivals[0]!).toBeGreaterThan(560);
  });

  it("refuses with rate, at once, when the next slot is further away than a subject would wait", async () => {
    const it0 = await rig(policy({ budget: { maxRequests: 50, maxRps: 0.05, maxWallMs: 600_000 } }));
    const session = await it0.session();
    expect((await call(session, "c1", "GET", "/widgets")).status).toBe(200);
    const started = Date.now();
    const second = await call(session, "c2", "GET", "/widgets");
    expect(second.headers.get("x-lockstep-refused")).toBe("rate");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(it0.upstream.server.exchanges()).toHaveLength(1);
    expect(it0.budget.sent).toBe(1);
  });
});

describe("live target, the placeholder swap", () => {
  const basic = (password: string): string => `Basic ${Buffer.from(`shop-user:${password}`).toString("base64")}`;

  it("gives the API the real credential at each place the contract names, and records only the placeholder", async () => {
    const it0 = await rig(policy());
    const session = await it0.session();
    const all: EvidenceRecord[] = [];
    const run = async (callId: string, path: string, headers: Record<string, string>): Promise<EvidenceRecord> => {
      const got = await call(session, callId, "GET", path, { headers });
      expect(got.status, callId).toBe(200);
      all.push(...got.records);
      return got.records[0]!;
    };
    const bearer = await run("bearer", "/widgets", { authorization: `Bearer ${it0.placeholder("bearer")}` });
    const basicRecord = await run("basic", "/basic/ping", { authorization: basic(it0.placeholder("basic")) });
    const header = await run("header", "/header/ping", { "X-Api-Key": it0.placeholder("headerKey") });
    const query = await run("query", `/query/ping?api_key=${it0.placeholder("queryKey")}&page=1`, {});
    const cookie = await run("cookie", "/cookie/ping", { cookie: `theme=dark; sid=${it0.placeholder("cookieKey")}` });

    const up = it0.upstream.server;
    expect(sent(up, 0, "authorization")).toBe(`Bearer ${CANARY}`);
    expect(sent(up, 1, "authorization")).toBe(basic(CANARY));
    expect(sent(up, 2, "x-api-key")).toBe(CANARY);
    expect(up.exchanges()[3]!.request.query).toBe(`api_key=${CANARY}&page=1`);
    expect(sent(up, 4, "cookie")).toBe(`theme=dark; sid=${CANARY}`);

    expect(bearer.rewritten).toEqual(["header:authorization", "header:user-agent", "header:x-lockstep-run"]);
    expect(basicRecord.rewritten).toContain("header:authorization");
    expect(header.rewritten).toContain("header:x-api-key");
    expect(query.rewritten).toContain("query:api_key");
    expect(cookie.rewritten).toContain("cookie:sid");
    for (const record of all) expect(record.unplaced).toBeUndefined();

    // The subject side: the placeholder where the subject put it, the secret nowhere.
    expect(bearer.exchange.request.headers).toContainEqual(["authorization", `Bearer ${it0.placeholder("bearer")}`]);
    expect(query.exchange.request.query).toBe(`api_key=${it0.placeholder("queryKey")}&page=1`);
    expect(JSON.stringify(all)).not.toContain(CANARY);
    expect(Buffer.from(JSON.stringify(all)).toString("base64")).not.toContain(Buffer.from(CANARY).toString("base64").slice(0, 24));
    for (const record of all) {
      const basicValue = record.exchange.request.headers.find(([name, value]) => name === "authorization" && value.startsWith("Basic "))?.[1];
      if (basicValue) expect(Buffer.from(basicValue.slice(6), "base64").toString()).not.toContain(CANARY);
    }

    // The run directory: the exchanges file and the ledger. A grep for the canary finds nothing.
    appendExchanges(join(it0.runDir, EXCHANGES_FILE), all, it0.runtime.creds);
    const files = filesUnder(it0.runDir);
    expect(files.map((file) => file.path.slice(it0.runDir.length + 1)).sort()).toEqual(["exchanges.ndjson", "ledger.ndjson"]);
    for (const file of files) {
      expect(file.text, file.path).not.toContain(CANARY);
      expect(file.text, file.path).not.toContain(Buffer.from(`shop-user:${CANARY}`).toString("base64"));
    }
    expect(files.find((file) => file.path.endsWith(EXCHANGES_FILE))!.text).toContain(it0.placeholder("bearer"));
    expect(JSON.stringify(session.refusals())).not.toContain(CANARY);
  });

  it("does not swap a placeholder in the body or in a place the contract does not name, and says where it was", async () => {
    const it0 = await rig(sandbox());
    const session = await it0.session();
    const inBody = await call(session, "body", "POST", "/widgets", { headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "x", note: it0.placeholder("bearer") }) });
    const inHeader = await call(session, "header", "GET", "/widgets", { headers: { "x-token": it0.placeholder("bearer") } });
    const bareToken = await call(session, "bare", "GET", "/widgets", { headers: { authorization: it0.placeholder("bearer") } });
    const wrongKey = await call(session, "query", "GET", `/widgets?token=${it0.placeholder("queryKey")}`);
    const wrongScheme = await call(session, "scheme", "GET", "/widgets", { headers: { authorization: `Bearer ${it0.placeholder("headerKey")}` } });

    expect(inBody.records[0]!.unplaced).toEqual(["body"]);
    expect(inHeader.records[0]!.unplaced).toEqual(["header:x-token"]);
    expect(bareToken.records[0]!.unplaced).toEqual(["header:authorization"]);
    expect(wrongKey.records[0]!.unplaced).toEqual(["query:token"]);
    expect(wrongScheme.records[0]!.unplaced).toEqual(["header:authorization"]);
    for (const got of [inBody, inHeader, bareToken, wrongKey, wrongScheme]) expect(got.records[0]!.rewritten).toEqual(["header:user-agent", "header:x-lockstep-run"]);

    // The API got each request with the placeholder still in it, and never the secret.
    const up = it0.upstream.server.exchanges();
    expect(up).toHaveLength(5);
    expect(Buffer.from(up[0]!.request.bodyBase64, "base64").toString()).toContain(it0.placeholder("bearer"));
    expect(up[1]!.request.headers).toContainEqual(["x-token", it0.placeholder("bearer")]);
    expect(up[2]!.request.headers).toContainEqual(["authorization", it0.placeholder("bearer")]);
    expect(up[3]!.request.query).toBe(`token=${it0.placeholder("queryKey")}`);
    expect(JSON.stringify(up)).not.toContain(CANARY);
  });

  it("takes the secret back out of an answer that echoes the request", async () => {
    const it0 = await rig(policy());
    const session = await it0.session();
    const got = await call(session, "echo", "GET", "/echo", { headers: { authorization: `Bearer ${it0.placeholder("bearer")}` } });
    expect(sent(it0.upstream.server, 0, "authorization")).toBe(`Bearer ${CANARY}`);
    expect(got.status).toBe(200);
    expect(got.text).not.toContain(CANARY);
    expect(got.text).toContain(it0.placeholder("bearer"));
    expect(got.headers.get("x-echo-authorization")).toBe(`Bearer ${it0.placeholder("bearer")}`);
    expect(JSON.stringify(got.records)).not.toContain(CANARY);
    expect(Buffer.from(got.records[0]!.exchange.response!.bodyBase64, "base64").toString()).not.toContain(CANARY);
  });

  it("sends nothing when the credential is bound to another origin", async () => {
    const it0 = await rig(policy(), { credentialOrigin: "https://api.shop.test" });
    const session = await it0.session();
    const got = await call(session, "c1", "GET", "/widgets", { headers: { authorization: `Bearer ${it0.placeholder("bearer")}` } });
    expect(got.status).toBe(599);
    expect(got.headers.get("x-lockstep-refused")).toBe("credential");
    expect(got.text).not.toContain(CANARY);
    expect(it0.upstream.server.exchanges()).toEqual([]);
    expect(it0.budget.sent).toBe(0);
    expect(await it0.target.health()).toMatchObject({ ok: false });
  });

  it("does not hold the secret in the placeholder map, and makes a new placeholder per run", () => {
    const first = makePlaceholders([{ scheme: "bearer", env: "SHOP_TOKEN" }, { scheme: "queryKey", env: "SHOP_TOKEN" }, { scheme: "nope", env: "OTHER" }], contract);
    const second = makePlaceholders([{ scheme: "bearer", env: "SHOP_TOKEN" }], contract);
    expect([...first.keys()].every((key) => /^lsph_[0-9a-f]{32}$/.test(key))).toBe(true);
    expect(new Set([...first.keys(), ...second.keys()]).size).toBe(4);
    expect([...first.values()]).toEqual([
      { credential: "SHOP_TOKEN", placements: [{ in: "header", name: "authorization", scheme: "bearer" }] },
      { credential: "SHOP_TOKEN", placements: [{ in: "query", name: "api_key" }] },
      { credential: "OTHER", placements: [] },
    ]);
  });
});

describe("live target, request tags", () => {
  const SUBJECTS = ["ts", "python", "python-async", "go", "cli", "mcp"];

  it("makes six subjects distinguishable at the API by run header and user agent", async () => {
    const it0 = await rig(policy({ runTag: "run-7f3a" }));
    for (const subject of SUBJECTS) {
      // The two Python subjects share one process, so they send the same user agent.
      const agent = subject.startsWith("python") ? "harbor-python/1.0" : `harbor-${subject}/1.0`;
      const got = await call(await it0.session(subject), "c1", "GET", "/widgets", { headers: { "user-agent": agent } });
      expect(got.status).toBe(200);
      // The subject's own request is recorded untouched.
      expect(got.records[0]!.exchange.request.headers).toContainEqual(["user-agent", agent]);
      expect(got.records[0]!.exchange.request.headers.some(([name]) => name === "x-lockstep-run")).toBe(false);
    }
    const up = it0.upstream.server;
    const agents = SUBJECTS.map((_subject, index) => sent(up, index, "user-agent")!);
    expect(new Set(agents).size).toBe(6);
    SUBJECTS.forEach((subject, index) => {
      expect(sent(up, index, "x-lockstep-run")).toBe("run-7f3a");
      expect(agents[index]).toMatch(new RegExp(`^harbor-\\S+/1\\.0 lockstep-check/\\S+ \\(run run-7f3a; subject ${subject}\\)$`));
    });
    expect(agents[1]).toContain("subject python)");
    expect(agents[2]).toContain("subject python-async)");
  });

  it("writes its own run header over one the subject sent, and keeps a tag to safe characters", async () => {
    const it0 = await rig(policy({ runTag: "run 1\r\nx-evil: 1" }));
    const got = await call(await it0.session("npm:@scope/pkg"), "c1", "GET", "/widgets", { headers: { "x-lockstep-run": "forged" } });
    expect(got.status).toBe(200);
    const request = it0.upstream.server.exchanges()[0]!.request;
    expect(request.headers.filter(([name]) => name === "x-lockstep-run")).toEqual([["x-lockstep-run", "run_1__x-evil:_1"]]);
    expect(request.headers.some(([name]) => name === "x-evil")).toBe(false);
    expect(sent(it0.upstream.server, 0, "user-agent")).toContain("subject npm:@scope/pkg)");
  });

  it("adds nothing when tagRequests is off", async () => {
    const it0 = await rig(policy({ tagRequests: false }));
    const got = await call(await it0.session(), "c1", "GET", "/widgets", { headers: { "user-agent": "harbor-ts/1.0" } });
    expect(got.records[0]!.rewritten).toBeUndefined();
    expect(sent(it0.upstream.server, 0, "user-agent")).toBe("harbor-ts/1.0");
    expect(sent(it0.upstream.server, 0, "x-lockstep-run")).toBeUndefined();
  });
});

describe("liveTarget", () => {
  it("is not deterministic, blames the API, and health sends nothing", async () => {
    const it0 = await rig(policy());
    expect(it0.target.deterministic).toBe(false);
    expect(it0.target.responseBlame).toBe("api");
    expect(it0.target.writable).toBe(false);
    expect(await it0.target.health()).toMatchObject({ ok: true });
    expect(it0.upstream.server.exchanges()).toEqual([]);
  });

  it("respond itself refuses an event stream and a redirect target, without the proxy in front", async () => {
    const elsewhere = await startRecordingServer();
    closers.push(() => elsewhere.close());
    const it0 = await rig(policy(), { elsewhere: elsewhere.url });
    const ask = (path: string) => it0.target.respond({ method: "GET", path, query: "", headers: [["accept", "*/*"]], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1" }, { seq: 0, attempt: 0, subject: "ts" });
    expect(await ask("/events")).toMatchObject({ status: 599, headers: { "x-lockstep-refused": "streaming-live" } });
    expect(await ask("/widgets/moved")).toMatchObject({ status: 302 });
    expect(elsewhere.exchanges()).toEqual([]);
    // A write handed straight to a read-only target is refused by PolicyFetch.
    const post = await it0.target.respond({ method: "POST", path: "/widgets", query: "", headers: [], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1" }, { seq: 1, attempt: 0, subject: "ts" });
    expect(post).toMatchObject({ status: 599, headers: { "x-lockstep-refused": "network" } });
    expect(it0.upstream.seen()).toEqual(["GET /root/events", "GET /root/widgets/moved"]);
  });

  it("health names a credential that is not in the store, and a base URL it cannot use", async () => {
    const temp = tempDir("live-health");
    closers.push(() => temp.remove());
    const runtime = testRuntime(temp.dir);
    const missing = liveTarget({ kind: "live", baseUrl: "http://127.0.0.1:9/root", policy: policy(), credentials: [{ scheme: "bearer", env: "NOT_SET" }] }, runtime);
    expect(await missing.health()).toEqual({ ok: false, detail: "no credential named NOT_SET for scheme bearer" });
    const bad = liveTarget({ kind: "live", baseUrl: "ftp://files.example", policy: policy(), credentials: [] }, runtime);
    expect(await bad.health()).toMatchObject({ ok: false });
    expect((await bad.respond({ method: "GET", path: "/widgets", query: "", headers: [], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1" }, { seq: 0, attempt: 0, subject: "ts" }))).toMatchObject({ status: 599 });
  });

  it("upstreamUrl keeps the base path and refuses a path that would leave it", () => {
    expect(upstreamUrl("http://127.0.0.1:4000/root/", "/widgets/w%2F1", "a=1&b=%20")).toBe("http://127.0.0.1:4000/root/widgets/w%2F1?a=1&b=%20");
    expect(upstreamUrl("https://api.example.com", "/v1/x", "")).toBe("https://api.example.com/v1/x");
    expect(() => upstreamUrl("http://127.0.0.1:4000/root", "/../admin", "")).toThrow();
    expect(() => upstreamUrl("http://127.0.0.1:4000/root", "/a/%2e%2e/b", "")).toThrow();
    expect(() => upstreamUrl("http://127.0.0.1:4000/root", "//elsewhere.test/x", "")).not.toThrow();
    expect(new URL(upstreamUrl("http://127.0.0.1:4000/root", "//elsewhere.test/x", "")).host).toBe("127.0.0.1:4000");
    expect(() => upstreamUrl("http://127.0.0.1:4000/root", "http://elsewhere.test/x", "")).toThrow();
    expect(() => upstreamUrl("http://user:pw@127.0.0.1:4000/root", "/x", "")).toThrow();
  });

  it("forwardHeaders drops what belongs to one connection and joins repeats", () => {
    expect(forwardHeaders([["host", "127.0.0.1:1"], ["connection", "keep-alive, x-hop"], ["x-hop", "1"], ["content-length", "3"], ["accept-encoding", "zstd"], ["expect", "100-continue"], ["accept", "a/b"], ["Accept", "c/d"], ["cookie", "a=1"], ["cookie", "b=2"], ["x-keep", "yes"]])).toEqual({ accept: "a/b, c/d", cookie: "a=1; b=2", "x-keep": "yes" });
  });
});
