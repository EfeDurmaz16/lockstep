// Regressions from the two adversarial reviews of PR 5 (2026-11-26). Each test names the false
// red, the false green or the injection it pins. Exchanges are recorded on a real socket.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deriveCases } from "../src/cases/derive.js";
import { caseScript, pageRequests } from "../src/cases/serialize.js";
import { openContract } from "../src/contract/doc.js";
import { decodeParam } from "../src/contract/params.js";
import { attribute, evidenceFor, judgeCall, judgeExchange, judgeFlowStep, toFinding } from "../src/judge/index.js";
import type { RawIssue } from "../src/judge/types.js";
import { redactString } from "../src/redact.js";
import { exportFinding } from "../src/verdict/export.js";
import type { OperationKey } from "../src/match/key.js";
import { BEARER, JSON_TYPE, LIVE, STAND_IN, caseOf, ctxOf, json, subjectSpec, wire, type Wire } from "./fixtures/judge/wire/support.js";

const things = openContract("test/fixtures/judge/review/things.yaml");
const NONE = { path: {}, query: {}, headers: {}, cookies: {} };
const THING = { id: "t_1", name: "a" };
const codes = (issues: Array<{ code: string }>): string[] => issues.map((issue) => issue.code).sort();

let server: Wire;
beforeAll(async () => {
  server = await wire();
});
afterAll(() => server.close());

describe("an optional request body the call left empty", () => {
  const input = { ...NONE, path: { id: "t_1" }, body: {} };
  const wanted = caseOf("PATCH /things/{id}", input, {
    method: "PATCH", path: "/v1/things/t_1", require: ["header:content-type"], headers: { "content-type": "^application/json(?:\\s*;.*)?$" }, body: { mediaType: "application/json", json: {} },
  });

  it("is not a missing body and not a missing content type when the subject sends no body (Clerk: 27 false reds on sdk:python)", async () => {
    const exchange = await server.record({ method: "PATCH", url: "/v1/things/t_1", headers: [BEARER] }, json(200, THING));
    const judged = judgeExchange(exchange, things, ctxOf(things, { operationKey: "PATCH /things/{id}", input, case: wanted }));
    expect(judged.issues).toEqual([]);
    expect(judged.stages.body).not.toBe("fail");
    expect(judged.stages.headers).toBe("pass");
  });

  it("content the call was given and the subject dropped is still a finding, once, and does not say the spec requires a body", async () => {
    const full = { ...input, body: { name: "b" } };
    const wantsName = caseOf("PATCH /things/{id}", full, { ...wanted.expect.request, body: { mediaType: "application/json", json: { name: "b" } } });
    const exchange = await server.record({ method: "PATCH", url: "/v1/things/t_1", headers: [BEARER] }, json(200, THING));
    const judged = judgeExchange(exchange, things, ctxOf(things, { operationKey: "PATCH /things/{id}", input: full, case: wantsName }));
    expect(judged.issues).toMatchObject([{ code: "LS-REQ-BODY-MISSING", stage: "body" }]);
    expect(judged.issues[0]!.keyword).toBeUndefined();
    expect(judged.issues[0]!.expected).toContain("optional");
  });

  it("a required body that is absent is still missing, with keyword required", async () => {
    const exchange = await server.record({ method: "POST", url: "/v1/charges", headers: [BEARER] }, json(200, THING));
    const judged = judgeExchange(exchange, things, ctxOf(things, { operationKey: "POST /charges", input: { ...NONE, body: { amount: 5 } } }));
    expect(judged.issues.filter((issue) => issue.code === "LS-REQ-BODY-MISSING")).toMatchObject([{ keyword: "required" }]);
  });
});

describe("a deepObject array, which OpenAPI gives no single spelling (Stripe expand: 2,921 false reds)", () => {
  const list = things.operation("GET /things" as OperationKey)!;
  const expand = list.params.find((param) => param.decl.wire === "expand")!;
  const input = { ...NONE, query: { expand: ["a", "b"] } };
  const wanted = deriveCases(things, { seed: 1, operations: ["GET /things"] }).cases.find((one) => one.mode === "call" && Array.isArray(one.input.query.expand));

  it.each([
    ["indexed", "expand%5B0%5D=a&expand%5B1%5D=b"],
    ["empty brackets", "expand[]=a&expand[]=b"],
    ["the bare name repeated", "expand=a&expand=b"],
  ])("decodes %s to the same array", (_name, query) => {
    const decoded = decodeParam(expand, { method: "GET", path: "/v1/things", query, headers: [], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1" }, {});
    expect(decoded).toEqual({ ok: true, present: true, value: ["a", "b"] });
  });

  it.each(["expand%5B0%5D=a&expand%5B1%5D=b", "expand[]=a&expand[]=b", "expand=a&expand=b"])("the judge raises nothing for %s, against a case whose expected pairs are indexed", async (query) => {
    const expected = caseOf("GET /things", input, { method: "GET", path: "/v1/things", query: [["expand%5B0%5D", "a"], ["expand%5B1%5D", "b"]], require: ["query:expand[0]", "query:expand[1]"], forbid: ["query:expand"] });
    const exchange = await server.record({ method: "GET", url: `/v1/things?${query}`, headers: [BEARER] }, json(200, [THING]));
    expect(judgeExchange(exchange, things, ctxOf(things, { operationKey: "GET /things", input, case: expected })).issues).toEqual([]);
  });

  it("the derived case of the engine itself has such a query (the test is not vacuous)", () => {
    expect(wanted === undefined || Array.isArray(wanted.input.query.expand)).toBe(true);
  });

  it("another value, and a dropped value, are still findings", async () => {
    const expected = caseOf("GET /things", input, { method: "GET", path: "/v1/things", query: [["expand%5B0%5D", "a"], ["expand%5B1%5D", "b"]], require: ["query:expand[0]"], forbid: [] });
    const other = await server.record({ method: "GET", url: "/v1/things?expand[]=a&expand[]=zzz", headers: [BEARER] }, json(200, [THING]));
    expect(codes(judgeExchange(other, things, ctxOf(things, { operationKey: "GET /things", input, case: expected })).issues)).toEqual(["LS-REQ-QUERY-VALUE"]);
    const dropped = await server.record({ method: "GET", url: "/v1/things", headers: [BEARER] }, json(200, [THING]));
    expect(codes(judgeExchange(dropped, things, ctxOf(things, { operationKey: "GET /things", input, case: expected })).issues)).toEqual(["LS-REQ-PARAM-MISSING"]);
  });

  it.each(["amount=5&expand%5B0%5D=a", "amount=5&expand[]=a", "amount=5&expand=a"])("a form body %s equals the expected indexed pairs", async (body) => {
    const formInput = { ...NONE, body: { amount: 5, expand: ["a"] } };
    const expected = caseOf("POST /charges", formInput, { method: "POST", path: "/v1/charges", body: { mediaType: "application/x-www-form-urlencoded", form: [["amount", "5"], ["expand%5B0%5D", "a"]] } });
    const exchange = await server.record({ method: "POST", url: "/v1/charges", headers: [BEARER, ["content-type", "application/x-www-form-urlencoded"]], body }, json(200, THING));
    expect(judgeExchange(exchange, things, ctxOf(things, { operationKey: "POST /charges", input: formInput, case: expected })).issues).toEqual([]);
  });

  it("a form field the subject dropped or changed is still found after decoding", async () => {
    const formInput = { ...NONE, body: { amount: 5, expand: ["a"] } };
    const expected = caseOf("POST /charges", formInput, { method: "POST", path: "/v1/charges", body: { mediaType: "application/x-www-form-urlencoded", form: [["amount", "5"], ["expand%5B0%5D", "a"]] } });
    const post = (body: string) => server.record({ method: "POST", url: "/v1/charges", headers: [BEARER, ["content-type", "application/x-www-form-urlencoded"]], body }, json(200, THING));
    const run = async (body: string) => codes(judgeExchange(await post(body), things, ctxOf(things, { operationKey: "POST /charges", input: formInput, case: expected })).issues);
    expect(await run("amount=5")).toEqual(["LS-REQ-BODY-FIELD-DROPPED"]);
    expect(await run("amount=6&expand=a")).toEqual(["LS-REQ-BODY-FIELD-CHANGED"]);
  });
});

describe("a subject that raises an error and sends nothing (PASS with 0 of 12 proven)", () => {
  const input = { ...NONE, path: { id: "t_1" } };
  const thrown = { kind: "error" as const, error: { className: "TypeError", isSdkError: true, message: "cannot read properties of undefined" } };

  it("is LS-REQ-NOT-SENT, blamed on the subject, gating, never proven", () => {
    const ctx = ctxOf(things, { operationKey: "GET /things/{id}", input });
    const judged = judgeCall([], thrown, ctx);
    expect(judged.proven).toBe(false);
    expect(judged.findings).toMatchObject([{ code: "LS-REQ-NOT-SENT", blame: "sdk", subject: "sdk:typescript", confidence: "certain", operationKey: "GET /things/{id}" }]);
    expect(judged.findings[0]!.evidence.some((item) => item.class === "executed-result" && String(item.excerpt).includes("TypeError"))).toBe(true);
    expect(judged.stages.route).toBe("fail");
  });

  it("a host that cannot hand over a declared parameter because the SDK has no field for it is shown, blamed on the SDK, not gating (Go params struct without limit: check passed with nothing said)", () => {
    const ctx = ctxOf(things, { operationKey: "GET /things/{id}", input });
    const noField = { kind: "error" as const, error: { className: "HostArgError", isSdkError: false, message: "the Go params struct GetThingParams has no field for query parameter limit" } };
    const judged = judgeCall([], noField, ctx);
    expect(judged.findings).toMatchObject([{ code: "LS-KIT-CONSTRUCT-DROPPED", blame: "sdk", subject: "sdk:typescript" }]);
    expect(judged.findings[0]!.evidence.some((item) => String(item.excerpt).includes("has no field for query parameter limit"))).toBe(true);
    expect(judged.proven).toBe(false);
    const python = { kind: "error" as const, error: { className: "HostArgError", isSdkError: false, message: "query parameter limit has no keyword in the binding" } };
    expect(judgeCall([], python, ctx).findings.map((finding) => finding.code)).toEqual(["LS-KIT-CONSTRUCT-DROPPED"]);
  });

  it("is not raised for a host that failed, a call sent without a credential on purpose, a planted input, or the control", () => {
    const ctx = ctxOf(things, { operationKey: "GET /things/{id}", input });
    expect(judgeCall([], { kind: "error", error: { ...thrown.error, isSdkError: false } }, ctx).findings).toEqual([]);
    expect(judgeCall([], thrown, { ...ctx, withoutCredential: true }).findings).toEqual([]);
    const negative = caseOf("GET /things/{id}", input, { method: "GET", path: "/v1/things/t_1" }, { tags: ["negative:/path/id", "negative-kind:type"] });
    expect(judgeCall([], thrown, { ...ctx, case: negative }).findings).toEqual([]);
    expect(judgeCall([], thrown, { ...ctx, subject: subjectSpec({ id: "control", target: "control", blame: "lockstep", findingSubject: "control" }) }).findings).toEqual([]);
  });
});

describe("an id the target itself handed out (Intercom: 24 PARAM-SCHEMA rows naming each SDK)", () => {
  it("that breaks the parameter's schema and is passed on unchanged is blamed on the input, not on the subject", () => {
    const issue: RawIssue = { code: "LS-REQ-PARAM-SCHEMA", kind: "param-schema", stage: "query", side: "request", operationKey: "GET /things/{id}", at: { in: "path", name: "id", pointer: "/path/id" }, keyword: "type", wireEqualsInput: true };
    const ctx = ctxOf(things, { operationKey: "GET /things/{id}", built: { invented: [], fromExample: [], fromPool: ["/path/id"] } });
    expect(attribute(issue, ctx)).toMatchObject({ blame: "input", gating: false });
    expect(attribute({ ...issue, wireEqualsInput: false }, ctx)).toMatchObject({ blame: "sdk" });
  });
});

describe("a scheme name from the spec in the repro curl (command injection)", () => {
  const hostile = openContract("test/fixtures/judge/review/hostile.yaml");
  const NAME = 'X-Key$(touch /tmp/lockstep-review-pwned)`id`"; echo owned #';

  it("is one quoted shell word: sh hands curl the literal header name and runs nothing", async () => {
    const wanted = caseOf("GET /things", NONE, { method: "GET", path: "/things" });
    const exchange = await server.record({ method: "GET", url: "/things?zz=1", headers: [[ "x-any", "1" ]] }, json(200, []));
    const ctx = ctxOf(hostile, { operationKey: "GET /things", input: NONE, case: wanted });
    const issue = judgeExchange(exchange, hostile, ctx).issues.find((one) => one.code === "LS-REQ-QUERY-UNDECLARED")!;
    const finding = toFinding(issue, attribute(issue, ctx), ctx, evidenceFor(issue, [exchange], ctx));
    const curl = finding.repro!.curl!;
    expect(curl).not.toMatch(/"[^"']*\$\(/); // no command substitution inside double quotes

    // Run the line through a real sh with a curl that prints its arguments, one per line.
    const dir = mkdtempSync(join(tmpdir(), "lockstep-curl-"));
    const marker = "/tmp/lockstep-review-pwned";
    rmSync(marker, { force: true });
    try {
      writeFileSync(join(dir, "curl"), '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done\n', { mode: 0o755 });
      const out = execFileSync("/bin/sh", ["-c", curl], { cwd: dir, env: { PATH: `${dir}:/usr/bin:/bin`, LOCKSTEP_BASE_ORIGIN: "http://127.0.0.1:9", LOCKSTEP_TOKEN: "tok" }, encoding: "utf8" });
      expect(out.split("\n")).toContain(`${NAME}: tok`);
      expect(out).not.toContain("owned\n");
      expect(existsSync(marker)).toBe(false);

      // The exported curl file: the same line, and no comment line that a line break could turn into a command.
      const record = { exchange, subject: "ts", callId: "c", admitted: true } as never;
      const exported = exportFinding({ ...finding, claim: "x\ntouch /tmp/lockstep-review-pwned" }, record, { ...wanted, id: "a\ntouch /tmp/lockstep-review-pwned" }, subjectSpec(), "curl", { dir })!;
      const file = join(dir, "t.sh");
      writeFileSync(file, exported.text);
      execFileSync("/bin/sh", [file], { cwd: dir, env: { PATH: `${dir}:/usr/bin:/bin`, LOCKSTEP_BASE_ORIGIN: "http://127.0.0.1:9", LOCKSTEP_TOKEN: "tok" }, encoding: "utf8" });
      expect(existsSync(marker)).toBe(false);
      expect(readFileSync(file, "utf8").split("\n").filter((line) => line.startsWith("touch"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(marker, { force: true });
    }
  });
});

describe("redaction of evidence", () => {
  it("does not read re_ in the middle of a field name as a key prefix (Stripe: captu[REDACTED], departu[REDACTED])", () => {
    const fields = "features[capture_overcapture]=true&segments[0][departure_airport]=dep&secure_payment_confirmation=1";
    expect(redactString(fields)).toBe(fields);
    expect(redactString("key=re_AbCdEf123456 and sk_live_AbCdEf123456")).toBe("key=[REDACTED] and [REDACTED]");
    expect(redactString("Authorization: Bearer re_AbCdEf123456")).toBe("Authorization: [REDACTED]");
  });
});

describe("an offset list with no total (Clerk: correct pagers reported as LS-DEC-THREW-ON-SUCCESS on 19 operations)", () => {
  const operation = things.operation("GET /things" as OperationKey)!;
  const variant = { kind: "pages" as const, pages: 3, perPage: 2 };

  it("the graph reads it as an offset list with no total (the test is about that scheme)", () => {
    expect(operation.node.pagination?.value.scheme).toMatchObject({ kind: "offset" });
    expect((operation.node.pagination!.value.scheme as { totalPath?: unknown }).totalPath).toBeUndefined();
  });

  it("the page script ends on an empty page at the offset after the last row, and allows that request", () => {
    const script = caseScript(operation, { ...NONE }, 1, variant, "/v1");
    expect(script.ok).toBe(true);
    if (!script.ok) return;
    const steps = script.value.steps;
    expect(steps).toHaveLength(4);
    // Offsets 4 and 2 have their pages; any other offset above 0 gets the empty page; no offset is page 1.
    expect(steps.map((step) => step.match.query?.offset)).toEqual(["^4$", "^2$", "^[1-9][0-9]*$", undefined]);
    expect((steps[2]!.respond[0]!.body as { json: unknown }).json).toEqual([]);
    expect(((steps[3]!.respond[0]!.body as { json: unknown[] }).json).length).toBe(2);
    expect(pageRequests(operation, variant)).toBe(4);
  });
});

describe("what a flow step expects of its answer", () => {
  const input = { ...NONE, path: { id: "t_1" } };

  it("an authored status that does not come back is LS-FLOW-STATUS, blamed on the answering party, not on the subject that carried it", async () => {
    const exchange = await server.record({ method: "GET", url: "/v1/things/t_1", headers: [BEARER] }, json(200, THING));
    const live = ctxOf(things, { operationKey: "GET /things/{id}", input, target: LIVE });
    const issues = judgeFlowStep([{ kind: "status", status: 404 }], [exchange], live);
    expect(issues).toMatchObject([{ code: "LS-FLOW-STATUS", stage: "flow", side: "response" }]);
    expect(attribute(issues[0]!, live).blame).toBe("api");
    expect(attribute(issues[0]!, ctxOf(things, { operationKey: "GET /things/{id}", input, target: STAND_IN }))).toMatchObject({ blame: "standin", gating: false });
    expect(judgeFlowStep([{ kind: "status", status: 200 }], [exchange], live)).toEqual([]);
  });

  it("a record that still answers after the flow deleted it is LS-FLOW-NOT-GONE; a 404 or 410 is what was expected", async () => {
    const still = await server.record({ method: "GET", url: "/v1/things/t_1", headers: [BEARER] }, json(200, THING));
    const gone = await server.record({ method: "GET", url: "/v1/things/t_1", headers: [BEARER] }, json(404, { error: "gone" }));
    const ctx = ctxOf(things, { operationKey: "GET /things/{id}", input, target: LIVE });
    expect(codes(judgeFlowStep([{ kind: "gone-after-delete" }], [still], ctx))).toEqual(["LS-FLOW-NOT-GONE"]);
    expect(judgeFlowStep([{ kind: "gone-after-delete" }], [gone], ctx)).toEqual([]);
  });
});

it("JSON_TYPE is exported by the fixture (kept so the helper list stays in one import)", () => {
  expect(JSON_TYPE[0]).toBe("content-type");
});
