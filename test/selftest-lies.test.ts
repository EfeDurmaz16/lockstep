// The lie catalog as data: what each lie applies to, and what its transform does to a request,
// an answer and a returned value. No subject and no socket: the transforms are pure.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { deriveCases } from "../src/cases/derive.js";
import type { WireCase } from "../src/cases/types.js";
import { openContract } from "../src/contract/doc.js";
import type { ContractOperation } from "../src/contract/types.js";
import type { OperationKey } from "../src/match/key.js";
import { LIES, scriptedAnswer } from "../src/selftest/lies.js";
import { plantRequest, plantResponse, sampleCases } from "../src/selftest/run.js";
import type { Lie, LieClass, SentRequest } from "../src/selftest/types.js";
import type { SubjectCall } from "../src/subjects/types.js";
import type { EvidenceRecord } from "../src/targets/types.js";
import type { WireRequest } from "../src/wirekit/exchange.js";
import type { Outcome } from "../src/wirekit/protocol.js";
import type { Respond } from "../src/wirekit/script.js";

const contract = openContract(resolve("test/fixtures/selftest/things.yaml"));
const cases = deriveCases(contract, { seed: 1 }).cases;
const lie = (id: string): Lie => LIES.find((one) => one.id === id)!;
const operation = (key: string): ContractOperation => contract.operation(key as OperationKey)!;
const caseOf = (key: string, source = "required-only"): WireCase => cases.find((one) => one.operationKey === key && one.source === source && one.mode === "call")!;
const callOf = (wireCase: WireCase, input = wireCase.input): SubjectCall => ({ callId: "c", operationKey: wireCase.operationKey, input, mode: "call", script: wireCase.respond });

function request(method: string, path: string, options: { query?: string; json?: unknown; headers?: Array<[string, string]> } = {}): WireRequest {
  const body = options.json === undefined ? "" : JSON.stringify(options.json);
  return {
    method, path, query: options.query ?? "",
    headers: [...(options.headers ?? []), ...(body ? [["content-type", "application/json"] as [string, string], ["content-length", String(Buffer.byteLength(body))] as [string, string]] : [])],
    bodyBase64: Buffer.from(body).toString("base64"), bodyBytes: Buffer.byteLength(body), httpVersion: "1.1",
  };
}
const bodyOf = (sent: WireRequest): string => Buffer.from(sent.bodyBase64, "base64").toString("utf8");

function onRequest(id: string, key: string, sent: WireRequest): SentRequest[] | undefined {
  const plant = lie(id).plant;
  if (plant.point !== "request") throw new Error(`${id} is not a request lie`);
  return plant.rewrite({ request: sent }, { operation: operation(key), wireCase: caseOf(key) });
}
function onAnswer(id: string, key: string, respond: Respond): Respond | undefined {
  const plant = lie(id).plant;
  if (plant.point !== "response") throw new Error(`${id} is not a response lie`);
  return plant.rewrite(respond, { operation: operation(key), wireCase: caseOf(key) });
}
function onResult(id: string, outcome: Outcome): Outcome | undefined {
  const plant = lie(id).plant;
  if (plant.point !== "result") throw new Error(`${id} is not a result lie`);
  return plant.rewrite(outcome, { operation: operation("GET /things/{id}"), wireCase: caseOf("GET /things/{id}") });
}

const THING = { note: "n", id: "th_1", size: 3, tag: "t" };
const ok = (json: unknown, status = 200): Respond => ({ status, body: { json } });

describe("the catalog", () => {
  it("has every class of DESIGN 3.9, unique ids, and a transform at the point each lie names", () => {
    const classes: LieClass[] = ["wrong-route", "dropped-body-field", "wrong-id", "double-send", "dropped-amount", "wrong-encoding", "missing-auth", "keyless-retry", "response-rename", "response-type", "response-null", "removed-route", "status-change", "dropped-rows", "empty-result"];
    expect([...new Set(LIES.map((one) => one.class))].sort()).toEqual([...classes].sort());
    expect(new Set(LIES.map((one) => one.id)).size).toBe(LIES.length);
    expect(LIES.length).toBeGreaterThanOrEqual(15);
    for (const one of LIES) {
      expect(one.plant.point, one.id).toBe(one.point);
      expect(one.describe.length).toBeGreaterThan(10);
    }
  });

  it("the sample is one call-mode case per operation, in the order list, get, create, update, delete of each resource", () => {
    const sample = sampleCases(contract, 1);
    expect(sample.map((one) => one.operationKey)).toEqual(["GET /things", "GET /things/{id}", "POST /things"]);
    expect(sample.every((one) => one.mode === "call")).toBe(true);
  });
});

describe("request lies", () => {
  it("wrong-route renames the last fixed segment and leaves the base path and the id alone", () => {
    expect(onRequest("request-wrong-route", "GET /things/{id}", request("GET", "/api/things/th_1"))![0]!.request.path).toBe("/api/things-renamed/th_1");
    expect(onRequest("request-wrong-route", "GET /things", request("GET", "/api/things"))![0]!.request.path).toBe("/api/things-renamed");
  });

  it("wrong-id changes the last path id, and applies only where the path has one", () => {
    expect(onRequest("request-wrong-id", "GET /things/{id}", request("GET", "/api/things/th_1"))![0]!.request.path).toBe("/api/things/1_ht");
    expect(onRequest("request-wrong-id", "GET /things/{id}", request("GET", "/api/things/aa"))![0]!.request.path).toBe("/api/things/aa0");
    expect(lie("request-wrong-id").applies(operation("GET /things"), callOf(caseOf("GET /things")))).toBe(false);
    expect(lie("request-wrong-id").applies(operation("GET /things/{id}"), callOf(caseOf("GET /things/{id}")))).toBe(true);
  });

  it("dropped-amount removes a number, dropped-field removes something that is not one; content-length follows the body", () => {
    const sent = request("POST", "/api/things", { json: { size: 3, note: "n" } });
    const amount = onRequest("request-dropped-amount", "POST /things", sent)![0]!.request;
    expect(JSON.parse(bodyOf(amount))).toEqual({ note: "n" });
    expect(amount.headers.find(([name]) => name === "content-length")![1]).toBe(String(amount.bodyBytes));
    expect(JSON.parse(bodyOf(onRequest("request-dropped-field", "POST /things", sent)![0]!.request))).toEqual({ size: 3 });
    // The required-only case sends only the number: nothing but a number to drop.
    expect(lie("request-dropped-field").applies(operation("POST /things"), callOf(caseOf("POST /things")))).toBe(false);
    expect(lie("request-dropped-amount").applies(operation("POST /things"), callOf(caseOf("POST /things")))).toBe(true);
    expect(onRequest("request-dropped-field", "POST /things", request("POST", "/api/things", { json: { size: 3 } }))).toBeUndefined();
  });

  it("double-send and keyless-retry apply to a request that is not safe to repeat, and to no read", () => {
    for (const id of ["request-double-send", "request-keyless-retry"]) {
      expect(lie(id).applies(operation("POST /things"), callOf(caseOf("POST /things")))).toBe(true);
      expect(lie(id).applies(operation("GET /things"), callOf(caseOf("GET /things")))).toBe(false);
    }
    const sent = request("POST", "/api/things", { json: { size: 3 }, headers: [["idempotency-key", "k1"]] });
    expect(onRequest("request-double-send", "POST /things", sent)).toHaveLength(2);
    const retry = onRequest("request-keyless-retry", "POST /things", sent)!;
    expect(retry.map((one) => one.answer?.status)).toEqual([503, undefined]);
    expect(retry.every((one) => !one.request.headers.some(([name]) => name === "idempotency-key"))).toBe(true);
  });

  it("missing-auth takes the credential out of the query, the header or the cookie the spec names, and applies only where one is asked for", () => {
    const got = onRequest("request-missing-auth", "GET /things", request("GET", "/api/things", { query: "tag=a&api_key=secret&tag=b" }))![0]!.request;
    expect(got.query).toBe("tag=a&tag=b");
    expect(onRequest("request-missing-auth", "GET /things", request("GET", "/api/things", { query: "tag=a" }))).toBeUndefined();
    expect(lie("request-missing-auth").applies(operation("GET /loose"), callOf(caseOf("GET /loose")))).toBe(false);
    expect(lie("request-missing-auth").applies(operation("GET /things"), callOf(caseOf("GET /things")))).toBe(true);
  });

  it("body-as-form sends the same fields as a urlencoded form", () => {
    const got = onRequest("request-body-as-form", "POST /things", request("POST", "/api/things", { json: { size: 3, note: "a b" } }))![0]!.request;
    expect(bodyOf(got)).toBe("size=3&note=a%20b");
    expect(got.headers.filter(([name]) => name === "content-type")).toEqual([["content-type", "application/x-www-form-urlencoded"]]);
  });

  it("query-flattened joins a repeated key into one value, and applies only to a call that sends a list", () => {
    const wireCase = caseOf("GET /things");
    expect(lie("request-query-flattened").applies(operation("GET /things"), callOf(wireCase))).toBe(false);
    expect(lie("request-query-flattened").applies(operation("GET /things"), callOf(wireCase, { ...wireCase.input, query: { tag: ["a", "b"] } }))).toBe(true);
    expect(onRequest("request-query-flattened", "GET /things", request("GET", "/api/things", { query: "tag=a&x=1&tag=b" }))![0]!.request.query).toBe("tag=a,b&x=1");
    expect(onRequest("request-query-flattened", "GET /things", request("GET", "/api/things", { query: "tag=a" }))).toBeUndefined();
  });

  it("plantRequest puts the planted requests in place of the first record, in order, with the planted answer", () => {
    const record: EvidenceRecord = { subject: "ts", callId: "c", admitted: true, exchange: { seq: 4, attempt: 0, stepIndex: 0, request: request("POST", "/api/things", { json: { size: 3 } }), response: { status: 201, headers: [], bodyBase64: "", bodyBytes: 0 }, clientAborted: false, startedMs: 10, durationMs: 2 } };
    const planted = plantRequest([record], onRequest("request-keyless-retry", "POST /things", record.exchange.request)!);
    expect(planted.map((one) => [one.exchange.seq, one.exchange.attempt, one.exchange.response?.status])).toEqual([[4, 0, 503], [5, 1, 201]]);
    expect(planted[1]!.exchange.startedMs).toBeGreaterThan(planted[0]!.exchange.startedMs);
    expect(record.exchange.response!.status).toBe(201);
  });
});

describe("response lies: only what the spec forbids", () => {
  it("rename picks a required field, never an optional one that comes first", () => {
    expect(onAnswer("response-renamed-field", "GET /things/{id}", ok(THING))!.body).toEqual({ json: { note: "n", id_renamed: "th_1", size: 3, tag: "t" } });
  });

  it("rename does not apply where the schema requires nothing: the spec allows that answer", () => {
    const loose = caseOf("GET /loose");
    expect(lie("response-renamed-field").applies(operation("GET /loose"), callOf(loose))).toBe(false);
    expect(onAnswer("response-renamed-field", "GET /loose", ok({ note: "n" }))).toBeUndefined();
  });

  it("retype changes the JSON type of a declared scalar; null picks a field the spec does not allow to be null", () => {
    expect(onAnswer("response-retyped-field", "GET /things/{id}", ok(THING))!.body).toEqual({ json: { note: 7, id: "th_1", size: 3, tag: "t" } });
    expect(onAnswer("response-null-field", "GET /things/{id}", ok({ tag: "t", size: 3 }))!.body).toEqual({ json: { tag: "t", size: null } });
    // `tag` is declared nullable: a null there is what the spec allows, so there is nothing to plant.
    expect(onAnswer("response-null-field", "GET /things/{id}", ok({ tag: "t" }))).toBeUndefined();
  });

  it("in a list answer the lie goes into the first row of the list the body holds", () => {
    const got = onAnswer("response-renamed-field", "GET /things", ok({ data: [THING, THING] }))!;
    // `data` itself is required, so it is the first place found.
    expect(Object.keys((got.body as { json: Record<string, unknown> }).json)).toEqual(["data_renamed"]);
    const typed = onAnswer("response-retyped-field", "GET /things", ok({ data: [THING, THING] }))!;
    expect((typed.body as { json: { data: Array<Record<string, unknown>> } }).json.data.map((row) => row.note)).toEqual([7, "n"]);
  });

  it("removed-route applies only to a route with no id; status-change only where an undeclared success status exists", () => {
    expect(lie("response-removed-route").applies(operation("GET /things/{id}"), callOf(caseOf("GET /things/{id}")))).toBe(false);
    expect(lie("response-removed-route").applies(operation("GET /things"), callOf(caseOf("GET /things")))).toBe(true);
    expect(onAnswer("response-removed-route", "GET /things", ok({ data: [] }))!.status).toBe(404);
    expect(onAnswer("response-status-changed", "GET /things/{id}", ok(THING))!.status).toBe(202);
    // GET /loose declares `default`: every status is declared, so there is no lie to tell.
    expect(lie("response-status-changed").applies(operation("GET /loose"), callOf(caseOf("GET /loose")))).toBe(false);
  });

  it("an error answer of the script is left as it is; plantResponse gives up when a success answer has nothing to change", () => {
    const failed: Respond = { status: 500, body: { json: { error: "x" } } };
    expect(onAnswer("response-renamed-field", "GET /things/{id}", failed)).toBe(failed);
    const script = caseOf("GET /things/{id}").respond;
    expect(scriptedAnswer({ script })).toBeDefined();
    expect(plantResponse(script, () => undefined)).toBeUndefined();
    const planted = plantResponse(script, (respond) => ({ ...respond, status: 299 }))!;
    expect(planted.steps.every((step) => step.respond.every((respond) => respond.status === 299))).toBe(true);
    expect(script.steps[0]!.respond[0]!.status).not.toBe(299);
  });
});

describe("result lies", () => {
  it("wrong-id changes the id of the value, or of its first row; nothing to change gives undefined", () => {
    expect(onResult("result-wrong-id", { kind: "value", value: { id: "th_1", size: 3 } })).toEqual({ kind: "value", value: { id: "1_ht", size: 3 } });
    expect(onResult("result-wrong-id", { kind: "value", value: { id: 41 } })).toEqual({ kind: "value", value: { id: 42 } });
    expect(onResult("result-wrong-id", { kind: "value", value: { data: [{ id: "a1" }, { id: "b2" }] } })).toEqual({ kind: "value", value: { data: [{ id: "1a" }, { id: "b2" }] } });
    expect(onResult("result-wrong-id", { kind: "value", value: { name: "x" } })).toBeUndefined();
    expect(onResult("result-wrong-id", { kind: "error", error: { className: "E", isSdkError: true, message: "m" } })).toBeUndefined();
  });

  it("dropped-rows removes the last row of the first list, also from the items of a paged call", () => {
    expect(onResult("result-dropped-rows", { kind: "value", value: [1, 2, 3] })).toEqual({ kind: "value", value: [1, 2] });
    expect(onResult("result-dropped-rows", { kind: "value", value: { data: [1, 2], more: false } })).toEqual({ kind: "value", value: { data: [1], more: false } });
    expect(onResult("result-dropped-rows", { kind: "value", value: [1, 2], items: [1, 2] })).toEqual({ kind: "value", value: [1], items: [1] });
    expect(onResult("result-dropped-rows", { kind: "value", value: { data: [] } })).toBeUndefined();
  });

  it("empty-result gives an empty object for a value that held something", () => {
    expect(onResult("result-empty", { kind: "value", value: { id: "a" } })).toEqual({ kind: "value", value: {} });
    expect(onResult("result-empty", { kind: "value", value: {} })).toBeUndefined();
    expect(onResult("result-empty", { kind: "value", value: null })).toBeUndefined();
  });
});
