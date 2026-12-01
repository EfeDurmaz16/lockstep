// The live judge and the docs target in live mode (design PR 9 4.5 "Live", stage E2). Every API here is a
// kernel recording server on a real socket; nothing is mocked. The cases of test/docs-check-execute.test.ts
// that a live target runs are ported here; that file stays until stage F removes docs-check/execute.ts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HARBOR_TOKEN, harborApiScript, type ApiToggle } from "../bench/criteria/check-engine/harbor-api.js";
import { fingerprintOf, judgeLive, learnNotFound, missingFields, sameFingerprint } from "../src/docs/judge/live.js";
import { openDocsContract, openDocsTarget, type DocsTarget } from "../src/docs/judge/target.js";
import type { JudgeInput } from "../src/docs/judge/types.js";
import type { DocsModel, WireCall } from "../src/docs/types.js";
import type { OperationKey } from "../src/match/key.js";
import { specView } from "../src/read/spec-view.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import type { Exchange } from "../src/wirekit/exchange.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import type { Respond, Script } from "../src/wirekit/script.js";
import { loadModel, modelOf, type GroupFixture } from "./fixtures/docs/models/e2/load.js";

const HARBOR_SPEC = join(import.meta.dirname, "..", "examples", "harbor", "openapi.yaml");
const THINGS_SPEC = join(import.meta.dirname, "fixtures", "docs", "models", "e2", "things.yaml");
const harbor = openDocsContract(HARBOR_SPEC);
const things = openDocsContract(THINGS_SPEC);

let scratch: string;
let server: RecordingServer;
beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "docs-judge-live-"));
  server = await startRecordingServer();
});
afterAll(async () => {
  await server.close();
  rmSync(scratch, { recursive: true, force: true });
});

function runtime(token?: string): RuntimeContext {
  const ctx = createRuntimeContext({ cwd: scratch, processEnv: {}, cacheDir: join(scratch, "cache") });
  if (token !== undefined) ctx.creds.add("LOCKSTEP_TOKEN", token, { from: "env" });
  return ctx;
}

async function liveOn(script: Script, contract = harbor, token: string | undefined = HARBOR_TOKEN): Promise<{ target: DocsTarget; ctx: RuntimeContext }> {
  server.reset();
  server.load(script);
  const ctx = runtime(token);
  const target = await openDocsTarget(ctx, { graphs: [contract.graph], apiHosts: ["api.harbor.test"], mode: { live: server.url }, contract, ...(token !== undefined ? { credential: "LOCKSTEP_TOKEN" } : {}) });
  return { target, ctx };
}

function inputOf(model: DocsModel, target: DocsTarget, ctx: RuntimeContext, contract = harbor, set: Record<string, string> = {}): JudgeInput {
  return { model, spec: { view: specView(contract.graph), graphs: [contract.graph] }, sdks: [], target, ctx, set };
}

async function judgeHarbor(toggles: ApiToggle[]) {
  const { target, ctx } = await liveOn(harborApiScript({ toggles }));
  try {
    return await judgeLive(inputOf(loadModel("harbor-api.json"), target, ctx));
  } finally {
    await target.close();
  }
}

const json = (status: number, body: unknown): Respond => ({ status, headers: { "content-type": "application/json" }, body: { json: body } });

describe("live judge: the three DM-06 plants", () => {
  it("the correct API gives no issue and judges every block", async () => {
    const observation = await judgeHarbor([]);
    expect(observation.issues).toEqual([]);
    expect(observation.judged.sort()).toEqual(["db_health_curl", "db_items_curl", "db_order_curl"]);
    expect(observation.claims.filter((claim) => claim.artifact === "api" && claim.aspect === "operation").every((claim) => claim.value === true)).toBe(true);
  });

  it("a removed endpoint is route-gone-live, although its 404 looks like a missing id", async () => {
    const observation = await judgeHarbor(["removed"]);
    expect(observation.issues.map((issue) => [issue.kind, issue.blocks[0], issue.severity])).toEqual([["route-gone-live", "db_items_curl", "high"]]);
    expect(observation.issues[0]!.found).toContain("GET /v1/orders/{id}");
    expect(observation.issues[0]!.evidence.every((evidence) => evidence.class === "executed-wire")).toBe(true);
    expect(observation.claims).toContainEqual(expect.objectContaining({ artifact: "api", operation: "GET /v1/orders/{id}/items", aspect: "operation", value: false }));
  });

  it("a renamed response field is response-field-live, naming the live field", async () => {
    const observation = await judgeHarbor(["rename"]);
    expect(observation.issues.map((issue) => [issue.kind, issue.blocks, issue.expected])).toEqual([["response-field-live", ["db_order_json", "db_order_curl"], "status"]]);
    expect(observation.issues[0]!.found).toBe("the live answer has state, not status");
  });

  it("a public endpoint that now answers 401 is auth-live", async () => {
    const observation = await judgeHarbor(["auth"]);
    expect(observation.issues.map((issue) => [issue.kind, issue.blocks[0]])).toEqual([["auth-live", "db_health_curl"]]);
    expect(observation.claims).toContainEqual(expect.objectContaining({ artifact: "api", operation: "GET /v1/health", aspect: "auth", value: "required" }));
  });
});

/** A things API: list with one record, th_1 found, everything else a 404 of the given shapes. */
function thingsScript(notFound: { route: Respond; resource: (id: string) => Respond }, extra: Script["steps"] = []): Script {
  return {
    name: "things",
    steps: [
      ...extra,
      { id: "list", match: { method: "GET", path: "/v1/things" }, respond: [json(200, { data: [{ id: "th_1", name: "one" }] })] },
      { id: "th_1", match: { method: "GET", path: "/v1/things/th_1" }, respond: [json(200, { id: "th_1", name: "one" })] },
      { id: "th_404", match: { method: "GET", path: "/v1/things/th_404" }, respond: [notFound.resource("th_404")] },
      { id: "random id", match: { method: "GET", pathPattern: "^/v1/things/lockstep-[0-9a-f]+$" }, respond: [notFound.resource("random")] },
      { id: "no route", match: {}, respond: [notFound.route] },
    ],
  };
}

const DISTINCT = { route: json(404, { error: "no_route" }), resource: () => json(404, { error: "not_found", message: "no such thing" }) };
const SAME = { route: json(404, { error: "not found" }), resource: () => json(404, { error: "not found" }) };

describe("live judge: two 404 fingerprints", () => {
  it("learnNotFound sends two GETs and tells a missing route from a missing id", async () => {
    const { target, ctx } = await liveOn(thingsScript(DISTINCT), things, undefined);
    try {
      const mark = target.mark();
      const profile = await learnNotFound(target, loadModel("things.json"), specView(things.graph), [things.graph]);
      expect(profile).toMatchObject({ distinguishable: true, probes: 2 });
      expect(profile.noRoute).toMatchObject({ status: 404, contentType: "application/json", bodyKeys: ["error"] });
      expect(profile.noResource).toMatchObject({ status: 404, bodyKeys: ["error", "message"] });
      expect(target.since(mark).map((exchange) => exchange.request.method)).toEqual(["GET", "GET"]);
      void ctx;
    } finally {
      await target.close();
    }
  });

  it("distinguishable: a missing id is accepted, a route that answers like a missing route is gone", async () => {
    const { target, ctx } = await liveOn(thingsScript(DISTINCT), things, undefined);
    try {
      // GET /v1/stats is documented and in the spec; this API answers it like a route it does not have.
      const observation = await judgeLive(inputOf(loadModel("things.json"), target, ctx, things));
      expect(observation.issues.map((issue) => [issue.kind, issue.blocks[0]])).toEqual([["route-gone-live", "db_stats"]]);
      expect(observation.notJudged).toEqual([{ block: "db_thing_literal", reason: "not-executed", detail: "the id does not exist; route accepted" }]);
      // The hole was filled from the documented list, and the sample matched the live answer.
      expect(observation.judged).toContain("db_thing_hole");
      expect(target.since(0).some((exchange) => exchange.request.path === "/v1/things/th_1")).toBe(true);
    } finally {
      await target.close();
    }
  });

  it("indistinguishable: an API that answers the same 404 for a missing route and a missing id is not judged", async () => {
    const { target, ctx } = await liveOn(thingsScript(SAME), things, undefined);
    try {
      const observation = await judgeLive(inputOf(loadModel("things.json"), target, ctx, things));
      expect(observation.issues).toEqual([]);
      expect(observation.notJudged).toEqual([
        { block: "db_thing_literal", reason: "not-executed", detail: "this API answers the same 404 for a missing route and a missing id" },
        { block: "db_stats", reason: "not-executed", detail: "this API answers the same 404 for a missing route and a missing id" },
      ]);
    } finally {
      await target.close();
    }
  });

  it("indistinguishable, with a parent route: the parent's 2xx proves the id exists, so the route is gone", async () => {
    // The harbor API: the removed sub-route answers the same 404 as a missing order.
    const { target, ctx } = await liveOn(harborApiScript({ removeRoutes: ["GET /v1/orders/{id}/items"] }));
    try {
      const observation = await judgeLive(inputOf(loadModel("harbor-api.json"), target, ctx));
      expect(observation.issues.map((issue) => issue.kind)).toEqual(["route-gone-live"]);
      expect(observation.issues[0]!.evidence).toHaveLength(2);
    } finally {
      await target.close();
    }
  });
});

function wire(method: string, path: string, headers: WireCall["headers"] = [], query: WireCall["query"] = []): WireCall {
  return { kind: "wire", method, host: "api.harbor.test", path, query, headers, via: "curl", span: { start: 0, end: 0 } };
}

describe("docs target, live: read-only and credentials (ported from docs-check-execute.test.ts)", () => {
  it("never sends a method that writes, whatever the docs show", async () => {
    const { target } = await liveOn(harborApiScript());
    try {
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "post"]) {
        const sent = await target.send(wire(method, "/v1/customers", [], []), { fill: () => undefined });
        expect(sent).toEqual({ refused: `${method.toUpperCase()} is not sent to a live API (read-only: GET and HEAD)` });
      }
      expect(server.exchanges()).toEqual([]);
    } finally {
      await target.close();
    }
  });

  it("drops every credential the example carries and sends only the target's token", async () => {
    const { target } = await liveOn(harborApiScript());
    try {
      const call = wire(
        "GET",
        "/v1/customers",
        [
          ["Authorization", { t: "lit", v: "Bearer DOC_A" }],
          ["Cookie", { t: "lit", v: "s=DOC_C" }],
          ["X-Api-Key", { t: "lit", v: "sk_live_DOC2" }],
          ["X-Session-Token", { t: "lit", v: "DOC_S" }],
          ["Accept", { t: "lit", v: "application/json" }],
        ],
        [
          ["limit", { t: "lit", v: 1 }],
          ["api_key", { t: "lit", v: "sk_live_DOCQ" }],
        ],
      );
      const sent = await target.send(call, { fill: () => undefined });
      expect("refused" in sent).toBe(false);
      const [arrived] = server.exchanges();
      expect(arrived!.response!.status).toBe(200);
      expect(arrived!.request.headers.find(([name]) => name === "authorization")).toEqual(["authorization", `Bearer ${HARBOR_TOKEN}`]);
      expect(arrived!.request.headers.find(([name]) => name === "accept")).toEqual(["accept", "application/json"]);
      expect(arrived!.request.query).toBe("limit=1");
      expect(JSON.stringify(server.exchanges())).not.toMatch(/DOC_|sk_live/);
      // What the docs target recorded holds the placeholder, never the secret.
      expect(JSON.stringify(target.since(0))).not.toContain(HARBOR_TOKEN);
    } finally {
      await target.close();
    }
  });

  it("does not count auth failures with a credential, rate limits, server errors or redirects as drift", async () => {
    for (const [respond, detail] of [
      [json(401, {}), "auth rejected (401); not counted as drift"],
      [json(429, {}), "the API answered 429; not counted as drift"],
      [json(503, {}), "the API answered 503; not counted as drift"],
      [{ status: 302, headers: { location: "https://elsewhere.test/login" } }, "redirected (302); not counted as drift"],
    ] as const) {
      const { target, ctx } = await liveOn({ name: "one answer", steps: [{ id: "all", match: {}, respond: [respond as Respond] }] });
      try {
        const model = modelOf({ apiHosts: ["api.harbor.test"], groups: [{ id: "g", operation: "GET /v1/customers/{id}", page: "c.md", requests: [{ id: "db_c", lang: "bash", code: "curl", lowered: [wire("GET", "/v1/customers/cus_9")] }], responses: [] }] });
        const observation = await judgeLive(inputOf(model, target, ctx));
        expect([observation.issues, observation.notJudged]).toEqual([[], [{ block: "db_c", reason: "not-executed", detail }]]);
      } finally {
        await target.close();
      }
    }
  });

  it("a fuzz of 1,000 random groups never sends anything but GET or HEAD to a live target", async () => {
    const { target, ctx } = await liveOn({ name: "accept all", steps: [{ id: "all", match: {}, respond: [json(200, { data: [{ id: "x_1" }] })] }] }, things, undefined);
    try {
      let seed = 0x9e3779b9;
      const next = (): number => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        return (seed >>> 0) / 0x100000000;
      };
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "post", "Get"];
      const paths = ["/v1/things", "/v1/things/{thing_id}", "/v1/stats", "/v1/other/{x}"];
      const groups: GroupFixture[] = Array.from({ length: 1000 }, (_, index) => {
        const path = pick(paths);
        const concrete = path.replace(/\{[^}]+\}/, `id_${index}`);
        const method = pick(methods);
        return {
          id: `g_${index}`,
          operation: `${method.toUpperCase()} ${path}` as OperationKey,
          page: `p${index % 7}.md`,
          canGate: next() > 0.1,
          requests: [{ id: `db_${index}`, lang: "bash", code: "curl", lowered: [wire(next() > 0.2 ? method : pick(methods), concrete, [], next() > 0.5 ? [["q", { t: "lit", v: index }]] : [])] }],
          responses: [],
        };
      });
      const observation = await judgeLive(inputOf(modelOf({ apiHosts: ["api.things.test"], groups }), target, ctx, things));
      const methodsSeen = new Set(server.exchanges().map((exchange) => exchange.request.method));
      expect([...methodsSeen].every((method) => method === "GET" || method === "HEAD")).toBe(true);
      expect(server.exchanges().length).toBeGreaterThan(0);
      // 200 documented requests at most, plus the two probes.
      expect(server.exchanges().length).toBeLessThanOrEqual(202);
      expect(observation.notJudged.some((entry) => entry.detail?.includes("at most 200"))).toBe(true);
      // And straight through send(): every write is refused before anything is built.
      for (let index = 0; index < 1000; index += 1) {
        const method = pick(["POST", "PUT", "PATCH", "DELETE", "delete", "Post"]);
        const sent = await target.send(wire(method, `/v1/things/id_${index}`), { fill: () => undefined });
        expect("refused" in sent).toBe(true);
      }
      expect([...new Set(server.exchanges().map((exchange) => exchange.request.method))].every((method) => method === "GET" || method === "HEAD")).toBe(true);
    } finally {
      await target.close();
    }
  }, 60_000);
});

describe("docs target, live with no spec (the design 11 fallback)", () => {
  it("sends reads straight through PolicyFetch in read-only mode, refuses writes, and judges nothing", async () => {
    server.reset();
    server.load(harborApiScript());
    const ctx = runtime(HARBOR_TOKEN);
    const target = await openDocsTarget(ctx, { graphs: [], apiHosts: ["api.harbor.test"], mode: { live: server.url }, credential: "LOCKSTEP_TOKEN" });
    try {
      expect(await target.send(wire("DELETE", "/v1/customers/cus_1"), { fill: () => undefined })).toEqual({ refused: "DELETE is not sent to a live API (read-only: GET and HEAD)" });
      const sent = await target.send(wire("GET", "/v1/customers/cus_1", [["Authorization", { t: "lit", v: "Bearer DOC_A" }]]), { fill: () => undefined });
      expect("refused" in sent ? sent.refused : sent.response?.status).toBe(200);
      expect(server.exchanges().map((exchange) => exchange.request.headers.find(([name]) => name === "authorization")?.[1])).toEqual([`Bearer ${HARBOR_TOKEN}`]);
      expect(JSON.stringify(target.since(0))).not.toContain(HARBOR_TOKEN);
      expect("refused" in sent ? [] : target.judge(sent)).toEqual([]);
      await expect(target.capture(async () => 1)).rejects.toThrow("capture needs the spec");
    } finally {
      await target.close();
    }
  });
});

describe("404 fingerprints", () => {
  it("take the request's path segments out of the body, so an answer that echoes the id hashes the same", () => {
    const answer = (path: string, body: string): Exchange => ({
      seq: 0,
      attempt: 0,
      stepIndex: -2,
      request: { method: "GET", path, query: "", headers: [], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1" },
      response: { status: 404, headers: [["content-type", "application/json; charset=utf-8"]], bodyBase64: Buffer.from(body).toString("base64"), bodyBytes: body.length },
      clientAborted: false,
      startedMs: 0,
      durationMs: 0,
    });
    const probe = fingerprintOf(answer("/v1/things/lockstep-0a1b2c", '{"error":"thing lockstep-0a1b2c not found"}'));
    const real = fingerprintOf(answer("/v1/things/th_404", '{"error":"thing th_404 not found"}'));
    const route = fingerprintOf(answer("/v1/nothing/here", '{"error":"no route"}'));
    expect(probe).toMatchObject({ status: 404, contentType: "application/json", bodyKeys: ["error"] });
    expect(sameFingerprint(probe, real)).toBe(true);
    expect(sameFingerprint(probe, route)).toBe(false);
    expect(sameFingerprint(undefined, undefined)).toBe(false);
  });
});

describe("response shape", () => {
  it("compares the fields a sample shows, arrays on their first element, and names the nearest live field", () => {
    expect(missingFields({ id: 1, status: "a", items: [{ sku: "x", qty: 1 }] }, { id: 1, state: "a", items: [{ sku: "x", quantity: 1 }], extra: true })).toEqual([
      { path: "status", nearest: "state" },
      { path: "items[].qty", nearest: "items[].quantity" },
    ]);
    expect(missingFields([{ a: 1 }], [])).toEqual([]);
    expect(missingFields({ a: { b: 1 } }, { a: "text" })).toEqual([]);
  });
});
