// The request judge (DESIGN 4.4, stages 1 to 5) on exchanges recorded on a real socket.
import { existsSync, readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { isFinding } from "../src/findings/index.js";
import { judge, judgeExchange } from "../src/judge/index.js";
import type { JudgeStage } from "../src/judge/types.js";
import type { WireRequest } from "../src/wirekit/exchange.js";
import { BEARER, JSON_TYPE, caseOf, ctxOf, json, wire, type Send, type Wire } from "./fixtures/judge/wire/support.js";

const shop = openContract("test/fixtures/judge/wire/shop.yaml");
const ORDER = { id: "ord_1", total: 1200, currency: "usd" };
const TENANT: [string, string] = ["x-tenant", "t_acme"];
const PAGE = { data: [ORDER], has_more: false, next_cursor: null };
const RESPONSE_STAGES: JudgeStage[] = ["status", "content-type", "response-body"];

let server: Wire;
beforeAll(async () => {
  server = await wire();
});
afterAll(() => server.close());

const codes = (issues: Array<{ code: string }>): string[] => issues.map((issue) => issue.code);

describe("the eight planted request faults (bench/data/labels/wire/check-engine/request-faults.json)", () => {
  const LABELS = "bench/data/labels/wire/check-engine/request-faults.json";
  const TRAP = "bench/data/traps/request-faults.yaml";
  interface Label {
    id: string;
    operation: string;
    request: WireRequest & { bodyJson?: unknown };
    expect: { code?: string; stage?: string; keyword?: string; parameter?: string; requestFindings?: number };
  }

  it("the label file and the probe spec are in the tree", () => {
    expect(existsSync(LABELS) && existsSync(TRAP)).toBe(true);
  });

  const labels = JSON.parse(readFileSync(LABELS, "utf8")) as { cases: Label[]; controls: Label[] };
  const probe = openContract(TRAP);
  const answer = (label: Label) => (label.operation.startsWith("POST") ? json(201, { id: "pay_1", total: 1200, currency: "usd" }) : json(200, []));
  const replay = (label: Label) =>
    server.record(
      {
        method: label.request.method,
        url: `${label.request.path}${label.request.query ? `?${label.request.query}` : ""}`,
        headers: label.request.headers.filter(([name]) => name !== "content-length"),
        ...(label.request.bodyBase64 ? { body: Buffer.from(label.request.bodyBase64, "base64") } : {}),
      },
      answer(label),
    );

  it("has eight faults and two controls", () => {
    expect([labels.cases.length, labels.controls.length]).toEqual([8, 2]);
  });

  for (const label of labels.cases) {
    it(`${label.id} raises ${label.expect.code}`, async () => {
      const exchange = await replay(label);
      // What crossed the socket is what the label says was sent.
      expect([exchange.request.method, exchange.request.path, exchange.request.query, exchange.request.bodyBase64]).toEqual([label.request.method, label.request.path, label.request.query, label.request.bodyBase64]);
      const ctx = ctxOf(probe, { operationKey: label.operation });
      const judged = judgeExchange(exchange, probe, ctx);
      const hit = judged.issues.find((issue) => issue.code === label.expect.code);
      expect(hit, `${label.id}: ${codes(judged.issues).join(", ") || "no issue"}`).toBeDefined();
      expect(hit!.stage).toBe(label.expect.stage);
      expect(hit!.side).toBe("request");
      if (label.expect.keyword) expect(hit!.keyword).toBe(label.expect.keyword);
      if (label.expect.parameter) expect(hit!.at.name).toBe(label.expect.parameter);
      const findings = judge(exchange, probe, ctx);
      expect(findings.some((finding) => finding.code === label.expect.code && finding.operationKey === label.operation && isFinding(finding))).toBe(true);
    });
  }

  for (const label of labels.controls) {
    it(`${label.id} raises nothing`, async () => {
      const exchange = await replay(label);
      expect(judge(exchange, probe, ctxOf(probe, { operationKey: label.operation }))).toEqual([]);
    });
  }

  it("names the schema pointer and never the same text on both sides", async () => {
    const exchange = await replay(labels.cases.find((label) => label.id.startsWith("RF-01"))!);
    const [issue] = judgeExchange(exchange, probe, ctxOf(probe, { operationKey: "POST /v1/payments" })).issues;
    expect(issue).toMatchObject({ schemaPointer: "#/components/schemas/NewPayment/properties/total/type", keyword: "type", expected: "type integer", observed: 'string "1200"', at: { in: "body", pointer: "/body/total" } });
  });
});

describe("stage 1, route: a failure stops every later stage", () => {
  const later: JudgeStage[] = ["security", "headers", "query", "body", ...RESPONSE_STAGES];
  // Each request also has no credential, no tenant header and an undeclared answer: nothing of that may be reported.
  const cases: Array<[string, Send, string, string, string]> = [
    ["no path of the spec", { method: "GET", url: "/v1/ordrs" }, "GET /orders", "LS-REQ-ROUTE", "wrong-route"],
    ["a declared path with another method", { method: "PATCH", url: "/v1/orders/ord_1" }, "GET /orders/{id}", "LS-REQ-METHOD", "wrong-method"],
    ["another operation than the one called", { method: "GET", url: "/v1/orders?nope=1" }, "GET /orders/{id}", "LS-REQ-OPERATION", "wrong-operation"],
  ];
  for (const [name, send, asked, code, kind] of cases) {
    it(`${name}: ${code}`, async () => {
      const exchange = await server.record(send, { status: 418, body: { text: "teapot" } });
      const judged = judgeExchange(exchange, shop, ctxOf(shop, { operationKey: asked }));
      expect(judged.issues.map((issue) => [issue.code, issue.kind, issue.stage])).toEqual([[code, kind, "route"]]);
      expect(judged.stages.route).toBe("fail");
      for (const stage of later) expect(judged.stages[stage], stage).toBe("skipped");
      expect(judged.issues[0]!.expected).not.toBe(judged.issues[0]!.observed);
    });
  }

  it("a docs fence asks for no operation: the route decides which one is judged", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders/ord_1", headers: [BEARER] }, json(200, ORDER));
    const judged = judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "README.md:70" }));
    expect([judged.operationKey, judged.issues]).toEqual(["GET /orders/{id}", []]);
  });

  it("a request with a matching route passes the stage and the base path is not part of the template", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders/ord_1", headers: [BEARER] }, json(200, ORDER));
    const judged = judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "GET /orders/{id}" }));
    expect(judged.issues).toEqual([]);
    expect(judged.stages).toMatchObject({ route: "pass", security: "pass", headers: "pass", query: "pass", body: "not-applicable", status: "pass", "content-type": "pass", "response-body": "pass" });
  });
});

describe("stage 2, security", () => {
  it("no credential: LS-REQ-AUTH-MISSING", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders/ord_1" }, json(200, ORDER));
    const judged = judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "GET /orders/{id}" }));
    expect(judged.issues).toMatchObject([{ code: "LS-REQ-AUTH-MISSING", stage: "security", at: { in: "header", name: "authorization" } }]);
  });

  it("another Authorization scheme: LS-REQ-AUTH-PLACEMENT, and the token is in no text", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders/ord_1", headers: [["authorization", "Token judge-test-token"]] }, json(200, ORDER));
    const ctx = ctxOf(shop, { operationKey: "GET /orders/{id}" });
    expect(codes(judgeExchange(exchange, shop, ctx).issues)).toEqual(["LS-REQ-AUTH-PLACEMENT"]);
    expect(JSON.stringify(judge(exchange, shop, ctx))).not.toContain("judge-test-token");
  });

  it("is skipped for a call sent without a credential on purpose, and not applicable on an open operation", async () => {
    const bare = await server.record({ method: "GET", url: "/v1/orders/ord_1" }, json(200, ORDER));
    const skipped = judgeExchange(bare, shop, ctxOf(shop, { operationKey: "GET /orders/{id}", withoutCredential: true }));
    expect([skipped.issues, skipped.stages.security]).toEqual([[], "skipped"]);
    const open = await server.record({ method: "GET", url: "/v1/health" }, json(200, { ok: true }));
    expect(judgeExchange(open, shop, ctxOf(shop, { operationKey: "GET /health" })).stages.security).toBe("not-applicable");
  });
});

describe("stage 3, headers", () => {
  it("a required header parameter that is not sent: LS-REQ-HEADER-MISSING", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders", headers: [BEARER] }, json(200, PAGE));
    expect(judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "GET /orders" })).issues).toMatchObject([{ code: "LS-REQ-HEADER-MISSING", stage: "headers", at: { in: "header", name: "X-Tenant", pointer: "/headers/X-Tenant" } }]);
  });

  it("a header value that breaks its schema: LS-REQ-HEADER-SCHEMA", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders", headers: [BEARER, ["x-tenant", "ACME"]] }, json(200, PAGE));
    expect(judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "GET /orders" })).issues).toMatchObject([{ code: "LS-REQ-HEADER-SCHEMA", keyword: "pattern", schemaPointer: "#/paths/~1orders/get/parameters/3/schema/pattern" }]);
  });

  it("a body in a media type the operation does not declare: LS-REQ-CONTENT-TYPE, and the body stage is skipped", async () => {
    const exchange = await server.record({ method: "POST", url: "/v1/orders", headers: [BEARER, ["content-type", "text/plain"]], body: "total=1" }, json(201, ORDER, { location: "/v1/orders/ord_1" }));
    const judged = judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "POST /orders" }));
    expect(judged.issues).toMatchObject([{ code: "LS-REQ-CONTENT-TYPE", expected: "application/json", observed: "text/plain" }]);
    expect(judged.stages.body).toBe("skipped");
  });

  it("a body on a GET that declares none: LS-REQ-BODY-UNDECLARED", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders/ord_1", headers: [BEARER, JSON_TYPE], body: "{}" }, json(200, ORDER));
    expect(exchange.request.bodyBytes).toBe(2);
    expect(codes(judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "GET /orders/{id}" })).issues)).toEqual(["LS-REQ-BODY-UNDECLARED"]);
  });

  it("a header the case fixes, with another value, and one it requires", async () => {
    const input = { path: {}, query: {}, headers: { "X-Tenant": "t_acme" }, cookies: {} };
    const wanted = caseOf("GET /orders", input, { method: "GET", path: "/v1/orders", headers: { accept: "^application/json$" }, require: ["header:idempotency-key"] });
    const exchange = await server.record({ method: "GET", url: "/v1/orders", headers: [BEARER, TENANT, ["accept", "text/html"]] }, json(200, PAGE));
    const judged = judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "GET /orders", input, case: wanted }));
    expect(judged.issues.map((issue) => [issue.code, issue.at.name])).toEqual([
      ["LS-REQ-HEADER-SCHEMA", "accept"],
      ["LS-REQ-HEADER-MISSING", "idempotency-key"],
    ]);
  });
});

describe("stage 4, query", () => {
  const input = { path: {}, query: { limit: 2, status: "open" }, headers: { "X-Tenant": "t_acme" }, cookies: {} };
  const wanted = caseOf("GET /orders", input, { method: "GET", path: "/v1/orders", query: [["limit", "2"], ["status", "open"]] });
  const list = (query: string) => server.record({ method: "GET", url: `/v1/orders${query}`, headers: [BEARER, TENANT] }, json(200, PAGE));
  const run = async (query: string) => judgeExchange(await list(query), shop, ctxOf(shop, { operationKey: "GET /orders", input, case: wanted }));

  it("the pairs the styles give for the input, in any order, pass", async () => {
    expect((await run("?status=open&limit=2")).issues).toEqual([]);
  });

  it("a changed value: LS-REQ-QUERY-VALUE with both sides", async () => {
    expect((await run("?limit=20&status=open")).issues).toMatchObject([{ code: "LS-REQ-QUERY-VALUE", at: { in: "query", name: "limit", pointer: "/query/limit" }, expected: '"limit=2"', observed: '"limit=20"', wireEqualsInput: false }]);
  });

  it("a scalar sent twice cannot be read in its style: reported once, as LS-REQ-QUERY-STYLE", async () => {
    expect(codes((await run("?limit=2&limit=2&status=open")).issues)).toEqual(["LS-REQ-QUERY-STYLE"]);
  });

  it("a dropped optional value the input holds: LS-REQ-QUERY-VALUE; a schema break is reported once, as LS-REQ-PARAM-SCHEMA", async () => {
    expect((await run("?limit=2")).issues).toMatchObject([{ code: "LS-REQ-QUERY-VALUE", at: { name: "status" }, observed: '"no status"' }]);
    expect((await run("?limit=2&status=closed")).issues).toMatchObject([{ code: "LS-REQ-PARAM-SCHEMA", keyword: "enum", at: { name: "status", pointer: "/query/status" } }]);
  });

  it("an undeclared key is LS-REQ-QUERY-UNDECLARED and is not also a value issue", async () => {
    expect((await run("?limit=2&status=open&lmit=5")).issues).toMatchObject([{ code: "LS-REQ-QUERY-UNDECLARED", at: { name: "lmit" }, wireEqualsInput: false }]);
  });

  it("required and forbidden names of the case", async () => {
    const strict = caseOf("GET /orders", input, { method: "GET", path: "/v1/orders", query: [["limit", "2"], ["status", "open"]], require: ["query:cursor"], forbid: ["query:status"] });
    const judged = judgeExchange(await list("?limit=2&status=open"), shop, ctxOf(shop, { operationKey: "GET /orders", input, case: strict }));
    expect(judged.issues.map((issue) => [issue.code, issue.at.name, issue.keyword])).toEqual([
      ["LS-REQ-PARAM-MISSING", "cursor", "required"],
      ["LS-REQ-QUERY-VALUE", "status", "forbid"],
    ]);
  });
});

describe("stage 4, path values against the input", () => {
  const get = async (sent: string, asked: unknown) => {
    const exchange = await server.record({ method: "GET", url: `/v1/orders/${sent}`, headers: [BEARER] }, json(200, { ...ORDER, id: sent }));
    return judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "GET /orders/{id}", input: { path: { id: asked }, query: {}, headers: {}, cookies: {} } }));
  };

  it("another record's id in the path: LS-REQ-PATH-VALUE with both sides, although the value passes its schema", async () => {
    expect((await get("ord_2", "ord_1")).issues).toMatchObject([
      { code: "LS-REQ-PATH-VALUE", kind: "path-value", stage: "query", at: { in: "path", name: "id", pointer: "/path/id" }, expected: 'id = "ord_1"', observed: 'id = "ord_2"', wireEqualsInput: false },
    ]);
  });

  it("the id the call was given, also percent-encoded or typed as a number, raises nothing", async () => {
    expect((await get("ord_1", "ord_1")).issues).toEqual([]);
    expect((await get("ord%201", "ord 1")).issues).toEqual([]);
    expect((await get("42", 42)).issues).toEqual([]);
  });

  it("a call that names no path value (a docs fence) is not judged for it", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/orders/ord_2", headers: [BEARER] }, json(200, ORDER));
    expect(judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "GET /orders/{id}", input: { path: {}, query: {}, headers: {}, cookies: {} } })).issues).toEqual([]);
  });
});

describe("stage 5, body", () => {
  const body = { total: 1200, currency: "usd", note: "gift", customer: { email: "a@b.test", name: "Ada" } };
  const input = { path: {}, query: {}, headers: {}, cookies: {}, body };
  const wanted = caseOf("POST /orders", input, { method: "POST", path: "/v1/orders", body: { mediaType: "application/json", json: body } });
  const created = json(201, ORDER, { location: "/v1/orders/ord_1" });
  const post = (text: string | undefined) => server.record({ method: "POST", url: "/v1/orders", headers: text === undefined ? [BEARER] : [BEARER, JSON_TYPE], ...(text === undefined ? {} : { body: text }) }, created);
  const run = async (sent: unknown, over: Parameters<typeof ctxOf>[1] = { operationKey: "POST /orders", input, case: wanted }) => judgeExchange(await post(typeof sent === "string" ? sent : JSON.stringify(sent)), shop, ctxOf(shop, over));

  it("the input on the wire, plus a default the spec declares, passes", async () => {
    expect((await run({ ...body, mode: "live" })).issues).toEqual([]);
  });

  it("no body where one is required: LS-REQ-BODY-MISSING", async () => {
    const judged = judgeExchange(await post(undefined), shop, ctxOf(shop, { operationKey: "POST /orders", input, case: wanted }));
    expect(judged.issues).toMatchObject([{ code: "LS-REQ-BODY-MISSING", stage: "body", wireEqualsInput: false }]);
  });

  it("an urlencoded form with no field is zero bytes, so no body is not a missing body; an absent JSON body still is", async () => {
    const forms = openContract("test/fixtures/judge/wire/form-optional.yaml");
    const none = { path: {}, query: {}, headers: {}, cookies: {}, body: {} };
    const ok = json(200, { ok: true });
    const search = await server.record({ method: "POST", url: "/v1/searches", headers: [["content-type", "application/x-www-form-urlencoded"]] }, ok);
    // With no case (a flow step) and with a case that expects no pair.
    expect(judgeExchange(search, forms, ctxOf(forms, { operationKey: "POST /searches", input: none })).issues).toEqual([]);
    const empty = caseOf("POST /searches", none, { method: "POST", path: "/v1/searches", body: { mediaType: "application/x-www-form-urlencoded", form: [] } });
    const judged = judgeExchange(search, forms, ctxOf(forms, { operationKey: "POST /searches", input: none, case: empty }));
    expect(judged.issues).toEqual([]);
    expect(judged.stages.body).toBe("pass");
    // A case that expects a pair still misses its body.
    const wantsPair = caseOf("POST /searches", { ...none, body: { q: "a" } }, { method: "POST", path: "/v1/searches", body: { mediaType: "application/x-www-form-urlencoded", form: [["q", "a"]] } });
    expect(codes(judgeExchange(search, forms, ctxOf(forms, { operationKey: "POST /searches", input: { ...none, body: { q: "a" } }, case: wantsPair })).issues)).toEqual(["LS-REQ-BODY-MISSING"]);
    // JSON has a way to write an empty object, so a required JSON body that is absent is missing.
    const note = await server.record({ method: "POST", url: "/v1/notes", headers: [] }, ok);
    expect(codes(judgeExchange(note, forms, ctxOf(forms, { operationKey: "POST /notes", input: none })).issues)).toEqual(["LS-REQ-BODY-MISSING"]);
  });

  it("a body that is not JSON: LS-REQ-BODY-MALFORMED", async () => {
    expect(codes((await run("{total:")).issues)).toEqual(["LS-REQ-BODY-MALFORMED"]);
  });

  it("a nested field the caller gave is not sent: LS-REQ-BODY-FIELD-DROPPED", async () => {
    const judged = await run({ ...body, customer: { name: "Ada" } });
    expect(judged.issues).toMatchObject([{ code: "LS-REQ-BODY-FIELD-DROPPED", at: { in: "body", name: "email", pointer: "/body/customer/email" }, wireEqualsInput: false }]);
  });

  it("a field with another value, valid for the schema: LS-REQ-BODY-FIELD-CHANGED", async () => {
    expect((await run({ ...body, total: 12 })).issues).toMatchObject([{ code: "LS-REQ-BODY-FIELD-CHANGED", at: { pointer: "/body/total" }, expected: "1200", observed: "12" }]);
  });

  it("a field the caller did not give and no default explains: LS-REQ-BODY-FIELD-ADDED", async () => {
    expect((await run({ ...body, mode: "test" })).issues).toMatchObject([{ code: "LS-REQ-BODY-FIELD-ADDED", at: { name: "mode", pointer: "/body/mode" } }]);
  });

  it("a subject that is not known to send every field is not blamed for a dropped one", async () => {
    const partial = ctxOf(shop, { operationKey: "POST /orders", input, case: wanted });
    partial.subject = { ...partial.subject, capabilities: { ...partial.subject.capabilities, bodyComplete: false } };
    expect(judgeExchange(await post(JSON.stringify({ total: 1200, currency: "usd" })), shop, partial).issues).toEqual([]);
  });

  it("a readOnly property in a request: LS-REQ-READONLY-SENT", async () => {
    const withId = { ...body, id: "ord_9" };
    const judged = await run(withId, { operationKey: "POST /orders", input: { ...input, body: withId } });
    expect(judged.issues).toMatchObject([{ code: "LS-REQ-READONLY-SENT", keyword: "readOnly", at: { name: "id", pointer: "/body/id" }, wireEqualsInput: true }]);
  });

  it("without a case the input of the call is the intent", async () => {
    const judged = await run({ total: 1200, currency: "usd" }, { operationKey: "POST /orders", input });
    expect(codes(judged.issues)).toEqual(["LS-REQ-BODY-FIELD-DROPPED", "LS-REQ-BODY-FIELD-DROPPED"]);
  });

  it("a request that broke the contract and got an error answer: the response stages are skipped", async () => {
    const exchange = await server.record({ method: "POST", url: "/v1/orders", headers: [BEARER, JSON_TYPE], body: JSON.stringify({ total: "x", currency: "usd" }) }, json(422, { message: "no" }));
    const judged = judgeExchange(exchange, shop, ctxOf(shop, { operationKey: "POST /orders" }));
    expect(codes(judged.issues)).toEqual(["LS-REQ-BODY-SCHEMA"]);
    for (const stage of RESPONSE_STAGES) expect(judged.stages[stage]).toBe("skipped");
  });
});

describe("purity", () => {
  it("judging the same exchange twice gives deep-equal findings with equal fingerprints", async () => {
    const exchange = await server.record({ method: "POST", url: "/v1/orders?x=1", headers: [BEARER, JSON_TYPE], body: JSON.stringify({ total: "12", currency: "gbp", extra: true }) }, json(201, { id: 5, currency: "usd" }));
    const ctx = ctxOf(shop, { operationKey: "POST /orders", input: { body: { total: 12, currency: "usd" } } });
    const first = judge(exchange, shop, ctx);
    const second = judge(structuredClone(exchange), shop, ctxOf(shop, { operationKey: "POST /orders", input: { body: { total: 12, currency: "usd" } } }));
    expect(first.length).toBeGreaterThan(3);
    expect(second).toEqual(first);
    expect(second.map((finding) => finding.fingerprint)).toEqual(first.map((finding) => finding.fingerprint));
    expect(new Set(first.map((finding) => finding.fingerprint)).size).toBe(first.length);
    for (const finding of first) expect(isFinding(finding)).toBe(true);
  });

  it("no clock and no random number in the judge's files", () => {
    for (const file of ["request.ts", "response.ts", "blame.ts", "codes.ts", "index.ts"]) {
      const text = readFileSync(`src/judge/${file}`, "utf8");
      expect(text, file).not.toMatch(/Date\.now|new Date|Math\.random|performance\.now|randomUUID|randomBytes|process\.env|process\.hrtime/);
    }
  });
});
