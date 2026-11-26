// Form and multipart spellings OpenAPI leaves to the implementation (Stripe, 2026-11-26: 766
// failing findings on a fresh kit after the first review fixes). A value the wire still carries in
// full is not a fault of the subject: it decodes to the input and at most draws the advisory
// LS-REQ-TEXT-SPELLING. A value the wire lost ([object Object], a field that is not there) still
// fails the run. Exchanges are recorded on a real socket.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectedRequest } from "../src/cases/serialize.js";
import { openContract } from "../src/contract/doc.js";
import { judgeExchange } from "../src/judge/index.js";
import { codeInfo } from "../src/judge/codes.js";
import type { OperationKey } from "../src/match/key.js";
import { BEARER, ctxOf, json, wire, type Wire } from "./fixtures/judge/wire/support.js";
import type { CaseInput } from "../src/cases/types.js";

const forms = openContract("test/fixtures/judge/review/forms.yaml");
const NONE = { path: {}, query: {}, headers: {}, cookies: {} };
const FORM: [string, string] = ["content-type", "application/x-www-form-urlencoded"];
const codes = (issues: Array<{ code: string }>): string[] => issues.map((issue) => issue.code).sort();
const gating = (issues: Array<{ code: string }>): string[] => codes(issues).filter((code) => codeInfo(code)?.tier === "gating");

let server: Wire;
beforeAll(async () => {
  server = await wire();
});
afterAll(() => server.close());

function caseFor(key: string, input: CaseInput) {
  const operation = forms.operation(key as OperationKey)!;
  return { id: `${key}#t`, operationKey: key, mode: "call" as const, input, built: {}, expect: { request: expectedRequest(operation, input, "/v1"), decoded: { kind: "wire-projection" as const } } } as never;
}

async function judgeForm(input: CaseInput, body: string) {
  const exchange = await server.record({ method: "POST", url: "/v1/alerts", headers: [BEARER, FORM], body }, json(200, {}));
  return judgeExchange(exchange, forms, ctxOf(forms, { operationKey: "POST /alerts", input, case: caseFor("POST /alerts", input) })).issues;
}

describe("an urlencoded body", () => {
  it("an array of objects sent without its index is the one-item array it spells (Stripe usage_threshold[filters]: 35 failing findings on every surface)", async () => {
    const input = { ...NONE, body: { filters: [{ customer: "c_1", type: "customer" }] } };
    const issues = await judgeForm(input, "filters%5Bcustomer%5D=c_1&filters%5Btype%5D=customer");
    expect(gating(issues)).toEqual([]);
    expect(codes(issues)).toEqual(["LS-REQ-TEXT-SPELLING"]);
  });

  it("the indexed spelling the control sends draws nothing", async () => {
    const input = { ...NONE, body: { filters: [{ customer: "c_1", type: "customer" }] } };
    expect(await judgeForm(input, "filters%5B0%5D%5Bcustomer%5D=c_1&filters%5B0%5D%5Btype%5D=customer")).toEqual([]);
  });

  it("an array of objects under anyOf, without its index, with a nested array and object, is read the same (Stripe products: 61 failing findings)", async () => {
    const input = { ...NONE, body: { products: [{ prices: ["p_1"], adjustable: { enabled: true } }] } };
    const issues = await judgeForm(input, "products%5Bprices%5D=p_1&products%5Badjustable%5D%5Benabled%5D=true");
    expect(gating(issues)).toEqual([]);
  });

  it("True for a boolean is a spelling, not a type error (Python: 375 failing findings on Stripe)", async () => {
    const input = { ...NONE, body: { flag: true } };
    const issues = await judgeForm(input, "flag=True");
    expect(gating(issues)).toEqual([]);
    expect(codes(issues)).toEqual(["LS-REQ-TEXT-SPELLING"]);
    expect(codeInfo("LS-REQ-TEXT-SPELLING")?.tier).toBe("advisory");
  });

  it("text no boolean spelling reads, or a boolean the wire turned around, still fails the run", async () => {
    expect(gating(await judgeForm({ ...NONE, body: { flag: true } }, "flag=yes"))).toEqual(["LS-REQ-BODY-SCHEMA"]);
    expect(gating(await judgeForm({ ...NONE, body: { flag: true } }, "flag=False"))).toEqual(["LS-REQ-BODY-FIELD-CHANGED"]);
  });

  it("an object written as [object Object] still fails the run", async () => {
    const input = { ...NONE, body: { filters: [{ customer: "c_1", type: "customer" }] } };
    expect(gating(await judgeForm(input, "filters=%5Bobject+Object%5D"))).not.toEqual([]);
  });
});

describe("a multipart body", () => {
  const boundary = "b-1";
  const part = (name: string, text: string, type?: string): string => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n${type ? `Content-Type: ${type}\r\n` : ""}\r\n${text}\r\n`;
  const file = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="file"\r\nContent-Type: application/octet-stream\r\n\r\nbytes\r\n`;
  const input = { ...NONE, body: { file: "bytes", expand: ["e_1"], link: { create: true } } };
  const send = async (parts: string) => {
    const exchange = await server.record({ method: "POST", url: "/v1/files", headers: [BEARER, ["content-type", `multipart/form-data; boundary=${boundary}`]], body: `${file}${parts}--${boundary}--\r\n` }, json(200, {}));
    return judgeExchange(exchange, forms, ctxOf(forms, { operationKey: "POST /files", input, case: caseFor("POST /files", input) })).issues;
  };

  it("an array part is compared by its items, not as JSON text (Stripe expand: a changed field on every SDK)", async () => {
    const issues = await send(`${part("expand", "e_1")}${part("link", '{"create":true}', "application/json")}`);
    expect(issues).toEqual([]);
  });

  it("an object sent as bracket-named parts is the object (Stripe file_link_data[create]: dropped and undeclared on every SDK)", async () => {
    const issues = await send(`${part("expand", "e_1")}${part("link[create]", "true")}`);
    expect(gating(issues)).toEqual([]);
  });

  it("an empty object has no bracket-named part to send: leaving it out is not a dropped field (Stripe metadata {} on POST /v1/files)", async () => {
    const withEmpty = { ...NONE, body: { file: "bytes", expand: ["e_1"], link: { create: true, meta: {} }, metadata: {} } };
    const exchange = await server.record({ method: "POST", url: "/v1/files", headers: [BEARER, ["content-type", `multipart/form-data; boundary=${boundary}`]], body: `${file}${part("expand", "e_1")}${part("link[create]", "true")}--${boundary}--\r\n` }, json(200, {}));
    expect(gating(judgeExchange(exchange, forms, ctxOf(forms, { operationKey: "POST /files", input: withEmpty, case: caseFor("POST /files", withEmpty) })).issues)).toEqual([]);
  });

  it("a part that is not there is still dropped", async () => {
    expect(gating(await send(part("expand", "e_1")))).toEqual(["LS-REQ-BODY-FIELD-DROPPED"]);
  });
});

describe("a deepObject object in the query", () => {
  it("written as [object Object] still fails the run (TypeScript on Stripe created: a real defect)", async () => {
    const input = { ...NONE, query: { created: { gt: 5 } } };
    const exchange = await server.record({ method: "GET", url: "/v1/items?created=%5Bobject+Object%5D", headers: [BEARER] }, json(200, []));
    const issues = judgeExchange(exchange, forms, ctxOf(forms, { operationKey: "GET /items", input, case: caseFor("GET /items", input) })).issues;
    expect(gating(issues)).toContain("LS-REQ-QUERY-STYLE");
  });
});
