import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { deriveCases, deriveCasesFor, formatCaseFile, parseCaseFile, regressionCase } from "../src/cases/derive.js";
import { CASES_FILE, type CaseFile } from "../src/cases/types.js";
import type { Finding } from "../src/findings/types.js";
import type { EvidenceRecord } from "../src/targets/types.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import { violations } from "./fixtures/cases/verify.js";

const contract = openContract("test/fixtures/cases/shop.yaml");

describe("deriveCasesFor", () => {
  const ids = (key: string, options = {}): string[] => deriveCasesFor(contract, key, options).cases.map((entry) => entry.id);

  it("a list operation: required-only, all-params, the iterate case, then one case per style and explode pair", () => {
    expect(ids("GET /orders")).toEqual([
      "GET /orders#required-only",
      "GET /orders#all-params",
      "GET /orders#required-only:pages",
      "GET /orders#encoding:deepObject-object",
      "GET /orders#encoding:pipeDelimited-noexplode-array",
      "GET /orders#encoding:form-noexplode-array",
    ]);
    const { cases } = deriveCasesFor(contract, "GET /orders");
    const pages = cases[2]!;
    expect(pages.mode).toBe("iterate");
    expect(pages.expect.decoded).toEqual({ kind: "items", count: 6 });
    expect(pages.expect.request.maxAttempts).toBe(3);
    expect(pages.respond.steps.map((step) => step.id)).toEqual(["page-3", "page-2", "page-1"]);
    expect(pages.tags).toEqual(["pagination:cursor"]);
    const deep = cases[3]!;
    expect(deep.tags).toEqual(["style:deepObject", "explode:true", "param:query:filter"]);
    expect(Object.keys(deep.input.query)).toEqual(["filter"]);
    expect(deep.expect.request.forbid).toEqual(["query:filter"]);
    for (const entry of cases) {
      expect(entry.writes).toBe("none");
      expect(entry.specPointer).toBe("#/paths/~1orders/get");
      expect(entry.expect.request.path).toBe("/v1/orders");
    }
  });

  it("a write: required-only, all-params and a nullable field sent as null; the idempotency key only where the call carries it", () => {
    const { cases } = deriveCasesFor(contract, "POST /orders");
    expect(cases.map((entry) => entry.id)).toEqual(["POST /orders#required-only", "POST /orders#all-params", "POST /orders#encoding:null-note"]);
    expect(cases.map((entry) => entry.writes)).toEqual(["creates", "creates", "creates"]);
    expect(cases.map((entry) => "idempotency-key" in entry.expect.request.headers)).toEqual([false, true, false]);
    expect((cases[2]!.input.body as Record<string, unknown>).note).toBeNull();
    expect(cases[0]!.expect.decoded).toEqual({ kind: "wire-projection" });
    expect(cases[0]!.built.fromExample).toEqual(["/body/customer_id"]);
  });

  it("path styles, a union body, a multipart part with a declared encoding and a declared example each get their case", () => {
    expect(ids("GET /labels/{colors}")).toEqual(["GET /labels/{colors}#required-only", "GET /labels/{colors}#encoding:label-noexplode-array"]);
    expect(ids("GET /points/{point}")).toEqual(["GET /points/{point}#required-only", "GET /points/{point}#encoding:matrix-object"]);
    expect(ids("POST /payments")).toEqual(["POST /payments#required-only", "POST /payments#encoding:oneOf-2"]);
    expect(ids("POST /uploads")).toEqual(["POST /uploads#required-only", "POST /uploads#all-params", "POST /uploads#encoding:part-meta"]);
    // The example that passes its schema is a case; the one that does not (name: 7) is not.
    const events = deriveCasesFor(contract, "POST /events").cases;
    expect(events.map((entry) => entry.id)).toEqual(["POST /events#required-only", "POST /events#example"]);
    expect(events[1]!.input.body).toEqual({ name: "signup" });
    expect(events[1]!.built.fromExample).toEqual(["/body"]);
    expect(deriveCasesFor(contract, "DELETE /orders/{id}").cases.map((entry) => entry.writes)).toEqual(["deletes"]);
  });

  it("evolve adds a forward-compat case for each change the success response has a place for, and only then", () => {
    expect(ids("GET /orders/{id}")).toEqual(["GET /orders/{id}#required-only"]);
    expect(ids("GET /orders/{id}", { evolve: true })).toEqual([
      "GET /orders/{id}#required-only",
      "GET /orders/{id}#forward-compat:unknown-field",
      "GET /orders/{id}#forward-compat:new-enum-value",
      "GET /orders/{id}#forward-compat:dropped-optional",
      "GET /orders/{id}#forward-compat:int64-above-2p53",
    ]);
    const evolved = deriveCasesFor(contract, "GET /orders/{id}", { evolve: true }).cases[1]!;
    expect(evolved.source).toBe("forward-compat");
    expect(evolved.expect.mustNotThrow).toBe(true);
    expect(ids("DELETE /orders/{id}", { evolve: true })).toEqual(["DELETE /orders/{id}#required-only"]);
  });

  it("maxPerOperation cuts from the end and sources picks the kinds", () => {
    expect(ids("GET /orders", { maxPerOperation: 2 })).toEqual(["GET /orders#required-only", "GET /orders#all-params"]);
    expect(ids("GET /orders", { sources: ["encoding"] }).every((id) => id.includes("#encoding:"))).toBe(true);
    expect(ids("GET /orders", { sources: ["all-params"] })).toEqual(["GET /orders#all-params"]);
  });

  it("an operation with no contract-valid input is skipped with the pointer, never given a case", () => {
    const derived = deriveCasesFor(contract, "POST /impossible");
    expect(derived.cases).toEqual([]);
    expect(derived.skipped).toMatch(/^no contract-valid input: #\/paths\/~1impossible\/post\/requestBody\/content\/application~1json\/schema\/properties\/id\/format \(/);
    expect(deriveCasesFor(contract, "GET /nowhere")).toEqual({ cases: [], skipped: "the contract has no such operation" });
  });
});

describe("deriveCases and the case file", () => {
  const file = deriveCases(contract, { evolve: true });
  const text = formatCaseFile(file);

  it("covers every operation: a case or a skip with its reason", () => {
    expect(file.schema).toBe("lockstep.cases/v1");
    expect(file.contract).toBe(contract.digest);
    expect(file.skipped.map((entry) => entry.operationKey)).toEqual(["POST /impossible", "GET /strict-search"]);
    expect(file.skipped[1]!.reason).toBe("no contract-valid input: #/paths/~1strict-search/get/parameters/0 (the query parameter \"flags\" decodes back to a different value)");
    const covered = new Set(file.cases.map((entry) => entry.operationKey));
    expect(contract.keys().filter((key) => !covered.has(key))).toEqual(["POST /impossible", "GET /strict-search"]);
    for (const entry of file.cases) expect(violations(contract, contract.operation(entry.operationKey as never)!, entry.input)).toEqual([]);
    expect(deriveCases(contract, { operations: ["GET /orders/{id}"] }).cases.map((entry) => entry.id)).toEqual(["GET /orders/{id}#required-only"]);
  });

  it("the same seed gives the same bytes; another seed gives other bytes", () => {
    expect(formatCaseFile(deriveCases(openContract("test/fixtures/cases/shop.yaml"), { evolve: true }))).toBe(text);
    expect(formatCaseFile(deriveCases(contract, { evolve: true, seed: 2 }))).not.toBe(text);
    expect(formatCaseFile(deriveCases(contract, { evolve: true, seed: 2 }))).toBe(formatCaseFile(deriveCases(contract, { evolve: true, seed: 2 })));
  });

  it("format sorts cases by id, ends with one newline and survives parse and format byte for byte", () => {
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.startsWith("{\n  \"schema\": \"lockstep.cases/v1\",\n  \"contract\": \"sha256:")).toBe(true);
    const parsed = parseCaseFile(text);
    const idsInFile = parsed.cases.map((entry) => entry.id);
    expect(idsInFile).toEqual([...idsInFile].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(formatCaseFile(parsed)).toBe(text);
    // Order in memory does not reach the file.
    const shuffled: CaseFile = { ...parsed, cases: [...parsed.cases].reverse(), skipped: [...parsed.skipped].reverse() };
    expect(formatCaseFile(shuffled)).toBe(text);
    expect(CASES_FILE).toBe("lockstep.cases.json");
  });

  it("parse throws on anything that is not lockstep.cases/v1", () => {
    const good = JSON.parse(text) as Record<string, unknown> & { cases: Array<Record<string, unknown>> };
    const broken = (change: (value: typeof good) => void): string => {
      const copy = JSON.parse(text) as typeof good;
      change(copy);
      return JSON.stringify(copy);
    };
    expect(() => parseCaseFile("not json")).toThrow(/lockstep\.cases\.json: not JSON/);
    expect(() => parseCaseFile("[]")).toThrow(/must be an object/);
    expect(() => parseCaseFile(broken((value) => { value.schema = "lockstep.cases/v2"; }))).toThrow(/schema is "lockstep.cases\/v2", expected "lockstep.cases\/v1"/);
    expect(() => parseCaseFile(broken((value) => { delete value.schema; }))).toThrow(/schema is undefined/);
    expect(() => parseCaseFile(broken((value) => { value.contract = "abc"; }))).toThrow(/contract must be a sha256 digest/);
    expect(() => parseCaseFile(broken((value) => { delete value.skipped; }))).toThrow(/skipped must be an array/);
    expect(() => parseCaseFile(broken((value) => { value.extra = 1; }))).toThrow(/unknown key "extra"/);
    expect(() => parseCaseFile(broken((value) => { value.cases[0]!.source = "guess"; }))).toThrow(/cases\[0\]: source "guess" is not a case source/);
    expect(() => parseCaseFile(broken((value) => { value.cases[0]!.mode = "poll"; }))).toThrow(/mode "poll"/);
    expect(() => parseCaseFile(broken((value) => { delete value.cases[0]!.input; }))).toThrow(/input must be an object/);
    expect(() => parseCaseFile(broken((value) => { (value.cases[0]!.expect as Record<string, Record<string, unknown>>).request!.query = [["a"]]; }))).toThrow(/query must be an array of \[name, value\] pairs/);
    expect(() => parseCaseFile(broken((value) => { (value.cases[0]!.expect as Record<string, Record<string, unknown>>).request!.headers = { a: "(" }; }))).toThrow(/not a valid RegExp source/);
    expect(() => parseCaseFile(broken((value) => { value.cases[0]!.respond = { steps: [{ match: {}, respond: [] }] }; }))).toThrow(/respond is not a script/);
    expect(() => parseCaseFile(broken((value) => { value.cases[0]!.writes = "maybe"; }))).toThrow(/writes "maybe"/);
    expect(() => parseCaseFile(broken((value) => { value.cases[0]!.surprise = true; }))).toThrow(/unknown key "surprise"/);
    expect(() => parseCaseFile(broken((value) => { value.cases[1]!.id = value.cases[0]!.id; }))).toThrow(/is used twice/);
    expect(good.cases.length).toBe(file.cases.length);
  });
});

describe("regressionCase", () => {
  let server: RecordingServer;
  beforeAll(async () => {
    server = await startRecordingServer();
  });
  afterAll(async () => {
    await server.close();
  });
  const finding = (operationKey: string | undefined): Finding => ({
    code: "LS-REQ-QUERY-STYLE",
    tool: "check",
    kind: "query-style",
    claim: "The client sends ids as repeated keys; the spec says one comma-joined value.",
    blame: "sdk",
    subject: "sdk:python",
    ...(operationKey === undefined ? {} : { operationKey }),
    evidence: [],
    evidenceClass: "executed-wire",
    severity: "high",
    confidence: "high",
    fingerprint: "f00dfeed12345678",
  } as unknown as Finding);

  it("reads the call back out of the recorded request and answers with the recorded response", async () => {
    server.load({ steps: [{ match: {}, respond: [{ status: 200, body: { json: { data: [], has_more: false } } }] }] });
    await (await fetch(`${server.url}/v1/orders?filter[status]=open&ids=3,1&limit=10`, { headers: { "X-Request-Id": "105f34b4-bf62-4eb5-aa37-3a6ffa2a87a9" } })).arrayBuffer();
    const record: EvidenceRecord = { exchange: server.exchanges()[0]!, subject: "kit:python" as EvidenceRecord["subject"], callId: "call-1", admitted: true };
    const made = regressionCase(finding("GET /orders"), record, contract);
    if (!made) throw new Error("no case");
    expect(made.id).toBe("GET /orders#regression:f00dfeed12345678");
    expect(made.source).toBe("regression");
    expect(made.tags).toEqual(["fingerprint:f00dfeed12345678", "code:LS-REQ-QUERY-STYLE", "subject:sdk:python"]);
    expect(made.input).toEqual({ path: {}, query: { filter: { status: "open" }, ids: [3, 1], limit: 10 }, headers: { "X-Request-Id": "105f34b4-bf62-4eb5-aa37-3a6ffa2a87a9" }, cookies: {} });
    expect(made.expect.request.query).toEqual([["filter[status]", "open"], ["ids", "3,1"], ["limit", "10"]]);
    expect(made.respond.steps[0]!.respond[0]).toMatchObject({ status: 200, headers: { "content-type": "application/json" } });
    expect(JSON.parse(Buffer.from((made.respond.steps[0]!.respond[0]!.body as { base64: string }).base64, "base64").toString("utf8"))).toEqual({ data: [], has_more: false });
    // It is a case like any other: it goes into the file and comes back.
    const text = formatCaseFile({ schema: "lockstep.cases/v1", contract: contract.digest, cases: [made], skipped: [] });
    expect(formatCaseFile(parseCaseFile(text))).toBe(text);
    // Without an operation key on the finding the route of the request names the operation.
    expect(regressionCase(finding(undefined), record, contract)?.operationKey).toBe("GET /orders");
  });

  it("is undefined when the record belongs to no operation of the contract", async () => {
    server.reset();
    server.load({ steps: [{ match: {}, respond: [{ status: 404 }] }] });
    await (await fetch(`${server.url}/v1/nowhere`)).arrayBuffer();
    const record: EvidenceRecord = { exchange: server.exchanges()[0]!, subject: "kit:python" as EvidenceRecord["subject"], callId: "call-2", admitted: true };
    expect(regressionCase(finding(undefined), record, contract)).toBeUndefined();
    expect(regressionCase(finding("GET /nowhere"), record, contract)).toBeUndefined();
  });
});

describe("import rules of src/cases", () => {
  const dir = "src/cases";
  const files = readdirSync(dir).filter((name) => name.endsWith(".ts"));
  const imports = (file: string): string[] => [...readFileSync(join(dir, file), "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((found) => found[1]!);

  it("has the four files of DESIGN section 1", () => {
    expect(files.sort()).toEqual(["derive.ts", "serialize.ts", "types.ts", "values.ts"]);
  });

  it("imports nothing from src/client, src/legacy-emit, an emitter or src/ir.ts, and only files that exist", () => {
    const emitters = /\/client\/|\/legacy-emit\/|\.\.\/ir\.js$|\/(?:kit|cli-kit|py-sdk|go|emit)\/|\.\.\/(?:kit-docs|mcp-server|mcp-server-runtime|doc-calls|serve|ts-sdk-modules|py-wire|wire|write|stub|example-synth)\.js$/;
    let seen = 0;
    for (const file of files) {
      for (const specifier of imports(file)) {
        seen += 1;
        expect(`${file}: ${specifier}`).not.toMatch(emitters);
        if (specifier.startsWith(".")) expect(existsSync(join(dir, specifier.replace(/\.js$/, ".ts"))), `${file}: ${specifier}`).toBe(true);
      }
    }
    expect(seen).toBeGreaterThan(20);
  });

  it("below it only the types of targets, flows, judge and subjects are read, and serialize writes requests with the contract's two encoders", () => {
    for (const file of files) {
      for (const specifier of imports(file)) {
        if (/\/(targets|flows|judge|subjects|engine|verdict|selftest)\//.test(specifier)) expect(`${file}: ${specifier}`).toMatch(/\/types\.js$/);
      }
    }
    const serialize = readFileSync(join(dir, "serialize.ts"), "utf8");
    expect(serialize).toMatch(/import \{ DEFAULT_BOUNDARY, encodeBody, encodeParam \} from "\.\.\/contract\/params\.js";/);
    expect(serialize).not.toMatch(/encodeURIComponent\((?!name\)|value\))/);
  });
});
