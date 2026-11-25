// The response judge (DESIGN 4.4, stages 6 to 8) on exchanges recorded on a real socket.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { judge, judgeExchange } from "../src/judge/index.js";
import type { ControlResult } from "../src/judge/types.js";
import { BEARER, CONTROL, JSON_TYPE, LIVE, REPLAY, STAND_IN, ctxOf, json, wire, type Wire } from "./fixtures/judge/wire/support.js";

const shop = openContract("test/fixtures/judge/wire/shop.yaml");
const ORDER = { id: "ord_1", total: 1200, currency: "usd" };
const TENANT: [string, string] = ["x-tenant", "t_acme"];

let server: Wire;
beforeAll(async () => {
  server = await wire();
});
afterAll(() => server.close());

const get = (respond: Parameters<Wire["record"]>[1], id = "ord_1") => server.record({ method: "GET", url: `/v1/orders/${id}`, headers: [BEARER] }, respond);
const list = (respond: Parameters<Wire["record"]>[1]) => server.record({ method: "GET", url: "/v1/orders", headers: [BEARER, TENANT] }, respond);
const GET_ORDER = { operationKey: "GET /orders/{id}", input: { path: { id: "ord_1" } } };
const issuesOf = async (exchange: Promise<Awaited<ReturnType<Wire["record"]>>>, over: Parameters<typeof ctxOf>[1] = GET_ORDER) => judgeExchange(await exchange, shop, ctxOf(shop, over));

describe("stage 8, the response body against the declared schema", () => {
  it("N2, a declared required field is missing: LS-RES-SCHEMA with keyword required", async () => {
    const judged = await issuesOf(get(json(200, { id: "ord_1", currency: "usd" })));
    expect(judged.issues).toMatchObject([
      { code: "LS-RES-SCHEMA", kind: "response-schema", stage: "response-body", side: "response", keyword: "required", at: { in: "body", name: "total", pointer: "/total" }, expected: "property total", observed: "no property total", responseStatus: 200 },
    ]);
    expect(judged.issues[0]!.schemaPointer).toMatch(/^#\/components\/schemas\/Order\/required/);
    expect(judged.stages).toMatchObject({ status: "pass", "content-type": "pass", "response-body": "fail" });
  });

  it("N2b, a declared field has another type: LS-RES-SCHEMA with keyword type", async () => {
    const judged = await issuesOf(get(json(200, { ...ORDER, total: "1200" })));
    expect(judged.issues).toMatchObject([{ code: "LS-RES-SCHEMA", keyword: "type", schemaPointer: "#/components/schemas/Order/properties/total/type", at: { pointer: "/total" }, expected: "type integer", observed: 'string "1200"' }]);
  });

  it("a body that is not JSON under a JSON content type: LS-RES-SCHEMA", async () => {
    const judged = await issuesOf(get({ status: 200, headers: { "content-type": "application/json" }, body: { text: "<html>" } }));
    expect(judged.issues).toMatchObject([{ code: "LS-RES-SCHEMA", keyword: "malformed" }]);
  });

  it("an empty body where a JSON body is declared for a success: LS-RES-SCHEMA", async () => {
    const judged = await issuesOf(get({ status: 200 }));
    expect(judged.issues).toMatchObject([{ code: "LS-RES-SCHEMA", keyword: "body", observed: "an empty body" }]);
  });

  it("a field an open schema does not declare: LS-RES-FIELD-UNDECLARED, once per schema and name", async () => {
    const page = json(200, { data: [{ ...ORDER, coupon: "x" }, { ...ORDER, coupon: "y" }], has_more: false, next_cursor: null, total_count: 2 });
    const call = { operationKey: "GET /orders", input: { headers: { "X-Tenant": "t_acme" } } };
    // The stand-in answers with the spec's own example: more fields than an open schema names say nothing about an API.
    expect((await issuesOf(list(page), { ...call, target: STAND_IN })).issues).toEqual([]);
    const judged = await issuesOf(list(page), { ...call, target: LIVE });
    expect(judged.issues.map((issue) => [issue.code, issue.at.name, issue.schemaPointer])).toEqual([
      ["LS-RES-FIELD-UNDECLARED", "coupon", "#/paths/~1orders/get/responses/200/content/application~1json/schema/properties/data/items"],
      ["LS-RES-FIELD-UNDECLARED", "total_count", "#/paths/~1orders/get/responses/200/content/application~1json/schema"],
    ]);
  });

  it("a required response header that is not sent: LS-RES-HEADER-MISSING", async () => {
    const exchange = server.record({ method: "POST", url: "/v1/orders", headers: [BEARER, JSON_TYPE], body: JSON.stringify({ total: 1200, currency: "usd" }) }, json(201, ORDER));
    const judged = await issuesOf(exchange, { operationKey: "POST /orders", input: { body: { total: 1200, currency: "usd" } } });
    expect(judged.issues).toMatchObject([{ code: "LS-RES-HEADER-MISSING", stage: "response-body", at: { in: "header", name: "location" } }]);
  });

  it("a pagination field of the wrong type: LS-RES-PAGINATION", async () => {
    const judged = await issuesOf(list(json(200, { data: [ORDER], has_more: true, next_cursor: { after: "ord_1" } })), { operationKey: "GET /orders", input: { headers: { "X-Tenant": "t_acme" } } });
    const paging = judged.issues.filter((issue) => issue.code === "LS-RES-PAGINATION");
    expect(paging).toMatchObject([{ kind: "pagination-field", keyword: "type", at: { in: "body", name: "next_cursor", pointer: "/next_cursor" }, observed: 'object {"after":"ord_1"}' }]);
    expect(paging[0]!.expected).toContain("string or integer or null");
  });

  it("a pagination field the schema declares with another type than a pager reads, holding a value the schema accepts, is not an issue", async () => {
    // Clerk's GET /logs: the fact reads `cursor` as the next cursor and the schema declares it an object.
    const logs = openContract("test/fixtures/judge/wire/cursor-object.yaml");
    const exchange = await server.record({ method: "GET", url: "/logs", headers: [] }, json(200, { data: [], cursor: { starting_after: "log_9" } }));
    expect(logs.operation("GET /logs" as never)!.node.pagination?.value.scheme).toMatchObject({ kind: "cursor", nextPath: ["cursor"] });
    expect(judgeExchange(exchange, logs, ctxOf(logs, { operationKey: "GET /logs", input: {}, target: LIVE })).issues).toEqual([]);
    const broken = await server.record({ method: "GET", url: "/logs", headers: [] }, json(200, { data: [], cursor: [1] }));
    expect(judgeExchange(broken, logs, ctxOf(logs, { operationKey: "GET /logs", input: {}, target: LIVE })).issues.map((issue) => issue.code).sort()).toEqual(["LS-RES-PAGINATION", "LS-RES-SCHEMA"]);
  });

  it("the item list is not where the pagination reads it: LS-RES-PAGINATION", async () => {
    const judged = await issuesOf(list(json(200, { items: [ORDER], has_more: false })), { operationKey: "GET /orders", input: { headers: { "X-Tenant": "t_acme" } } });
    expect(judged.issues.filter((issue) => issue.code === "LS-RES-PAGINATION")).toMatchObject([{ keyword: "required", at: { name: "data" } }]);
  });

  it("a correct page and a 204 with no body raise nothing", async () => {
    expect((await issuesOf(list(json(200, { data: [ORDER], has_more: true, next_cursor: "c2" })), { operationKey: "GET /orders", input: { headers: { "X-Tenant": "t_acme" } } })).issues).toEqual([]);
    const gone = await issuesOf(server.record({ method: "DELETE", url: "/v1/orders/ord_1", headers: [BEARER] }, { status: 204 }), { operationKey: "DELETE /orders/{id}" });
    expect([gone.issues, gone.stages["content-type"], gone.stages["response-body"]]).toEqual([[], "not-applicable", "not-applicable"]);
  });
});

describe("stages 6 and 7, status and content type", () => {
  it("a status the operation does not declare: LS-RES-STATUS-UNDECLARED, and the later stages are skipped", async () => {
    const judged = await issuesOf(get(json(500, { oops: true })));
    expect(judged.issues).toMatchObject([{ code: "LS-RES-STATUS-UNDECLARED", stage: "status", expected: "status 200 | 404", observed: "status 500" }]);
    expect([judged.stages["content-type"], judged.stages["response-body"]]).toEqual(["skipped", "skipped"]);
  });

  it("a media type the response does not declare: LS-RES-CONTENT-TYPE", async () => {
    const judged = await issuesOf(get({ status: 200, headers: { "content-type": "text/plain" }, body: { text: "ok" } }));
    expect(judged.issues).toMatchObject([{ code: "LS-RES-CONTENT-TYPE", stage: "content-type", expected: "application/json", observed: "text/plain" }]);
  });

  it("a declared error status with its declared body passes", async () => {
    // The request names another id than the call was given (ord_1), which is the request judge's finding
    // (LS-REQ-PATH-VALUE, test/judge-request.test.ts). This test is about the answer: nothing on the response side.
    const judged = await issuesOf(get(json(404, { error: "not found" }), "ord_404"));
    expect(judged.issues.filter((issue) => issue.side === "response")).toEqual([]);
    expect(judged.issues.map((issue) => issue.code)).toEqual(["LS-REQ-PATH-VALUE"]);
  });

  it("a 599 refusal by the proxy is never judged", async () => {
    const exchange = await server.record({ method: "PATCH", url: "/v1/nowhere" }, { status: 599, headers: { "x-lockstep-refused": "read-only" }, body: { text: "refused" } });
    const judged = judgeExchange(exchange, shop, ctxOf(shop, GET_ORDER));
    expect([judged.judged, judged.issues]).toEqual([false, []]);
    expect(Object.values(judged.stages).filter((state) => state !== "skipped" && state !== "not-applicable")).toEqual([]);
    expect(judge(exchange, shop, ctxOf(shop, GET_ORDER))).toEqual([]);
  });

  it("an exchange with no response has nothing to judge on the response side", async () => {
    const exchange = await get(json(200, ORDER));
    const { response: _dropped, ...cut } = exchange;
    const judged = judgeExchange({ ...cut, fault: "reset" }, shop, ctxOf(shop, GET_ORDER));
    expect([judged.issues, judged.stages.status, judged.stages["response-body"]]).toEqual([[], "not-applicable", "not-applicable"]);
  });
});

describe("the status rules that need a live target", () => {
  const pooled = { invented: [], fromExample: [], fromPool: ["/path/id"] };
  const invented = { invented: ["/path/id"], fromExample: [], fromPool: [] };

  it("404 on a declared route whose id this target returned: LS-API-ROUTE-MISSING, and nothing after it", async () => {
    const judged = await issuesOf(get(json(404, { error: "no route" })), { ...GET_ORDER, target: LIVE, built: pooled });
    expect(judged.issues).toMatchObject([{ code: "LS-API-ROUTE-MISSING", kind: "route-missing", stage: "status", observed: "HTTP 404" }]);
    expect(judged.stages["response-body"]).toBe("skipped");
  });

  it("also on a replayed recording, and on 405", async () => {
    expect((await issuesOf(get({ status: 405 }), { ...GET_ORDER, target: REPLAY, built: pooled })).issues).toMatchObject([{ code: "LS-API-ROUTE-MISSING" }]);
  });

  it("not when the id was invented, and never on the stand-in", async () => {
    expect((await issuesOf(get(json(404, { error: "no such order" })), { ...GET_ORDER, target: LIVE, built: invented })).issues).toEqual([]);
    expect((await issuesOf(get(json(404, { error: "no such order" })), { ...GET_ORDER, built: pooled })).issues).toEqual([]);
  });

  it("401 on an operation the spec declares open: LS-API-AUTH-REQUIRED", async () => {
    const exchange = server.record({ method: "GET", url: "/v1/health" }, json(401, { error: "token" }));
    expect((await issuesOf(exchange, { operationKey: "GET /health", target: LIVE })).issues).toMatchObject([{ code: "LS-API-AUTH-REQUIRED", kind: "auth-required" }]);
    const closed = await issuesOf(get(json(401, { error: "token" })), { ...GET_ORDER, target: LIVE });
    expect(closed.issues.map((issue) => issue.code)).toEqual(["LS-RES-STATUS-UNDECLARED"]);
  });

  it("a 4xx when the control's contract-valid request was rejected: LS-API-REJECTS-VALID", async () => {
    const body = JSON.stringify({ total: 1200, currency: "usd" });
    const post = () => server.record({ method: "POST", url: "/v1/orders", headers: [BEARER, JSON_TYPE], body }, json(400, { error: "currency not enabled" }));
    const over = { operationKey: "POST /orders", input: { body: { total: 1200, currency: "usd" } }, target: LIVE };
    const rejected: ControlResult = { kind: "rejected", status: 400, excerpt: "currency not enabled" };
    expect((await issuesOf(post(), { ...over, control: rejected })).issues).toMatchObject([{ code: "LS-API-REJECTS-VALID", stage: "status", observed: "HTTP 400" }]);
    // The control's own exchange.
    expect((await issuesOf(post(), { ...over, subject: CONTROL })).issues).toMatchObject([{ code: "LS-API-REJECTS-VALID" }]);
    // The control was accepted: the declared 400 is an error answer to this subject, and no API code is raised.
    expect((await issuesOf(post(), { ...over, control: { kind: "accepted", status: 201 } })).issues).toEqual([]);
    // On the stand-in the rule does not exist.
    expect((await issuesOf(post(), { ...over, target: STAND_IN, control: rejected })).issues).toEqual([]);
  });
});
