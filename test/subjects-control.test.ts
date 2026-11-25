import { createHash } from "node:crypto";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deriveCasesFor } from "../src/cases/derive.js";
import type { ExpectedRequest, WireCase } from "../src/cases/types.js";
import { openContract } from "../src/contract/doc.js";
import { queryText } from "../src/contract/params.js";
import type { Contract } from "../src/contract/types.js";
import { judgeCall } from "../src/judge/index.js";
import type { JudgeContext } from "../src/judge/types.js";
import type { OperationKey } from "../src/match/key.js";
import { CONTROL_ID, controlSubject, controlUserAgent } from "../src/subjects/control.js";
import { FAKE_CREDENTIAL } from "../src/subjects/kit.js";
import type { Subject, SubjectCall, SubjectResult } from "../src/subjects/types.js";
import { closeLedger, openLedger } from "../src/targets/ledger.js";
import { liveTarget } from "../src/targets/live.js";
import { refusedReason, refusedRespond } from "../src/targets/policy.js";
import { makePlaceholders, startProxy } from "../src/targets/proxy.js";
import type { ProxySession, Target } from "../src/targets/types.js";
import { bodyText, header, headers, type WireRequest } from "../src/wirekit/exchange.js";
import type { Respond, Script } from "../src/wirekit/script.js";
import { startRecordingServer } from "../src/wirekit/server.js";
import { CANARY, budget, filesUnder, policy, sandbox, shopContract, startUpstream, tempDir, testRuntime } from "./fixtures/targets/harness.js";

// The control subject through the real proxy (startProxy) on real sockets. A call is answered by
// the script of its case, by a hand-written script, or by a live target that is a recording
// server on loopback. What the control sent is read from the session's own records.

const harbor = openContract("examples/harbor/openapi.yaml");
const shop = openContract("test/fixtures/cases/shop.yaml");
const PLACEHOLDER = `lsph_${"0123456789abcdef".repeat(2)}`;

const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** Never asked when a script answers; says so when one does not. */
const scriptsOnly: Target = {
  spec: { kind: "stand-in" },
  deterministic: true,
  writable: true,
  responseBlame: "standin",
  respond: async () => refusedRespond("fault", "no script step matched"),
  health: async () => ({ ok: true, detail: "scripts only" }),
  close: async () => {},
};

async function rig(contract: Contract, credential: string | null = PLACEHOLDER): Promise<{ control: Subject; session: ProxySession }> {
  const temp = tempDir("control");
  const ledger = openLedger(temp.dir);
  const runtime = testRuntime(temp.dir);
  const session = await startProxy({ target: scriptsOnly, contract, subject: CONTROL_ID, ledger, budget: budget(), runtime });
  const control = controlSubject({ contract, session, runtime, scratch: temp.dir, goCacheDir: temp.dir, ...(credential !== null ? { credential } : {}) });
  closers.push(() => control.close(), () => session.close(), () => closeLedger(ledger), () => temp.remove());
  return { control, session };
}

const callOf = (wireCase: WireCase): SubjectCall => ({ callId: wireCase.id, operationKey: wireCase.operationKey, input: wireCase.input, mode: "call", script: wireCase.respond });

function ran(result: SubjectResult): Extract<SubjectResult, { kind: "ran" }> {
  if (result.kind !== "ran") throw new Error(`not provable: ${result.reason} ${result.detail}`);
  return result;
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** A multipart body split by hand: name, filename, content type and the content bytes of each part. */
function partsOf(request: WireRequest): Array<{ name: string; filename?: string; contentType?: string; content: Buffer }> {
  const boundary = /boundary=("?)([^";]+)\1/.exec(header(request, "content-type") ?? "")?.[2];
  if (!boundary) throw new Error("no boundary in the content type");
  const text = Buffer.from(request.bodyBase64, "base64").toString("latin1");
  expect(text.endsWith(`--${boundary}--\r\n`)).toBe(true);
  return text.split(`--${boundary}`).slice(1, -1).map((chunk) => {
    const cut = chunk.indexOf("\r\n\r\n");
    const head = chunk.slice(2, cut);
    const filename = /filename="([^"]*)"/.exec(head)?.[1];
    const contentType = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1];
    return { name: /[; ]name="([^"]*)"/.exec(head)![1]!, ...(filename !== undefined ? { filename } : {}), ...(contentType !== undefined ? { contentType } : {}), content: Buffer.from(chunk.slice(cut + 4, -2), "latin1") };
  });
}

/** Every way a recorded request differs from the request the case expects. [] is a match. */
function differences(request: WireRequest, expected: ExpectedRequest): string[] {
  const out: string[] = [];
  if (request.method !== expected.method) out.push(`method ${request.method}, expected ${expected.method}`);
  if (request.path !== expected.path) out.push(`path ${request.path}, expected ${expected.path}`);
  const sentRows = request.query === "" ? [] : request.query.split("&").sort();
  const wantRows = expected.query.length === 0 ? [] : queryText(expected.query).split("&").sort();
  if (JSON.stringify(sentRows) !== JSON.stringify(wantRows)) out.push(`query ${JSON.stringify(sentRows)}, expected ${JSON.stringify(wantRows)}`);
  const queryNames = new Set(sentRows.map((row) => decodeURIComponent(row.split("=")[0]!)));
  for (const name of expected.require) {
    const [where, key] = [name.slice(0, name.indexOf(":")), name.slice(name.indexOf(":") + 1)];
    if (where === "query" ? !queryNames.has(key) : header(request, key) === undefined) out.push(`required ${name} is missing`);
  }
  for (const name of expected.forbid) {
    const [where, key] = [name.slice(0, name.indexOf(":")), name.slice(name.indexOf(":") + 1)];
    if (where === "query" ? queryNames.has(key) : header(request, key) !== undefined) out.push(`forbidden ${name} is present`);
  }
  for (const [name, source] of Object.entries(expected.headers)) {
    const value = header(request, name);
    if (value === undefined || !new RegExp(source, "i").test(value)) out.push(`header ${name} is ${JSON.stringify(value)}, expected /${source}/`);
  }
  const body = expected.body;
  if (!body) {
    if (request.bodyBytes !== 0) out.push(`a body of ${request.bodyBytes} bytes, expected none`);
    if (header(request, "content-type") !== undefined) out.push("a content type with no body");
    return out;
  }
  const bytes = Buffer.from(request.bodyBase64, "base64");
  if (header(request, "content-length") !== String(bytes.length)) out.push(`content-length ${header(request, "content-length")}, body ${bytes.length}`);
  if (body.json !== undefined && JSON.stringify(JSON.parse(bytes.toString("utf8"))) !== JSON.stringify(body.json)) out.push(`json body ${bytes.toString("utf8")}`);
  if (body.form) {
    const sent = bytes.toString("utf8").split("&").filter(Boolean).sort();
    const want = body.form.map(([name, value]) => `${name}=${value}`).sort();
    if (JSON.stringify(sent) !== JSON.stringify(want)) out.push(`form body ${JSON.stringify(sent)}, expected ${JSON.stringify(want)}`);
  }
  if (body.parts) {
    const sent = partsOf(request).map((part) => ({
      name: part.name,
      ...(part.filename !== undefined ? { filename: part.filename } : {}),
      ...(part.contentType !== undefined ? { contentType: part.contentType } : {}),
      ...(part.filename !== undefined ? { sha256: sha256(part.content) } : { text: part.content.toString("utf8") }),
    }));
    if (JSON.stringify(sent) !== JSON.stringify(body.parts)) out.push(`parts ${JSON.stringify(sent)}, expected ${JSON.stringify(body.parts)}`);
  }
  if (body.sha256 !== undefined && sha256(bytes) !== body.sha256) out.push(`body sha256 ${sha256(bytes)}, expected ${body.sha256}`);
  return out;
}

function judgeContext(contract: Contract, control: Subject, wireCase: WireCase): JudgeContext {
  return {
    contract, tool: "check", subject: control.spec, case: wireCase, built: wireCase.built,
    call: { callId: wireCase.id, operationKey: wireCase.operationKey, input: wireCase.input, mode: "call" },
    target: { kind: "stand-in", deterministic: true, responseBlame: "standin" },
    redact: (text) => text,
  };
}

const singleCases = (contract: Contract): WireCase[] => contract.keys().flatMap((key) => deriveCasesFor(contract, key, { seed: 1 }).cases).filter((one) => one.mode === "call");

describe("controlSubject: what it is", () => {
  it("is the engine's own subject, blamed on Lockstep, bound to every operation", async () => {
    const { control } = await rig(harbor);
    expect(control.spec).toMatchObject({ id: "control", target: "control", source: "engine", root: "", findingSubject: "control", blame: "lockstep", idempotency: "never" });
    expect(control.spec.capabilities).toEqual({ pager: "first-page", responseMap: "identity", bodyComplete: true, modes: ["call"] });
    expect([...control.bound()]).toEqual([...harbor.keys()]);
    expect(control.unbound().size).toBe(0);
  });

  it("a body in a media type the encoder cannot build is unsupported-media, and nothing is sent for it", async () => {
    // An operation whose only request media type cannot be built never reaches the contract: the
    // graph leaves it out. So the case that can happen is one of several declared types.
    const media = openContract("test/fixtures/flow-plan/control.yaml");
    const { control, session } = await rig(media);
    expect(media.operation("POST /documents" as OperationKey)!.body!.media.map((entry) => `${entry.mediaType} ${entry.kind}`)).toEqual(["application/json json", "application/xml other"]);
    expect([...control.bound()]).toEqual([...media.keys()]);
    expect(control.unbound().size).toBe(0);
    const input = { path: {}, query: {}, headers: {}, cookies: {}, body: { title: "a" } };
    for (const mediaType of ["application/xml", "application/yaml"]) {
      const refused = await control.invoke({ callId: mediaType, operationKey: "POST /documents", input: { ...input, mediaType }, mode: "call" });
      expect(refused).toMatchObject({ kind: "not-provable", reason: "unsupported-media" });
      expect((refused as { detail: string }).detail).toContain(mediaType);
    }
    session.begin("probe");
    expect(await session.end()).toEqual([]);
    const sent = ran(await control.invoke({ callId: "json", operationKey: "POST /documents", input, mode: "call", script: { steps: [{ match: { method: "POST" }, respond: [{ status: 201 }] }] } }));
    expect(sent.records).toHaveLength(1);
    expect(sent.records[0]!.exchange.request).toMatchObject({ method: "POST", path: "/api/documents" });
    expect(bodyText(sent.records[0]!.exchange.request)).toBe('{"title":"a"}');
    expect(sent.outcome).toEqual({ kind: "value", value: null });
  });

  it("has no iterate or stream mode, does not know an operation outside the contract, and sends nothing once closed", async () => {
    const { control, session } = await rig(harbor);
    const input = { path: {}, query: {}, headers: {}, cookies: {} };
    expect(await control.invoke({ callId: "a", operationKey: "GET /v1/orders", input, mode: "iterate" })).toMatchObject({ kind: "not-provable", reason: "unsupported-mode" });
    expect(await control.invoke({ callId: "b", operationKey: "GET /v1/nope", input, mode: "call" })).toMatchObject({ kind: "not-provable", reason: "no-binding" });
    await control.close();
    expect(await control.invoke({ callId: "c", operationKey: "GET /v1/health", input, mode: "call" })).toMatchObject({ kind: "not-provable", reason: "load-failed" });
    session.begin("probe");
    expect(await session.end()).toEqual([]);
  });
});

describe("controlSubject: the request is the one the case expects", () => {
  it.each([["Harbor", harbor], ["the cases fixture", shop]] as const)("%s: every derived single-request case arrives as expect.request says, once, and the judge finds nothing", async (_name, contract) => {
    const { control } = await rig(contract);
    const cases = singleCases(contract);
    expect(cases.length).toBeGreaterThan(contract.keys().length);
    const seenOperations = new Set<string>();
    for (const wireCase of cases) {
      const result = ran(await control.invoke(callOf(wireCase)));
      expect(result.records.map((record) => record.callId), wireCase.id).toEqual([wireCase.id]);
      const record = result.records[0]!;
      expect(record.subject).toBe("control");
      expect(refusedReason(record.exchange), wireCase.id).toBeUndefined();
      expect(differences(record.exchange.request, wireCase.expect.request), wireCase.id).toEqual([]);
      expect(headers(record.exchange.request, "user-agent"), wireCase.id).toEqual([controlUserAgent(testRuntime(".").version)]);
      const judged = judgeCall(result.records, undefined, judgeContext(contract, control, wireCase));
      expect(judged.findings.map((finding) => `${wireCase.id}: ${finding.code} ${finding.claim}`)).toEqual([]);
      if ((record.exchange.response?.status ?? 0) < 300) expect(judged.proven, wireCase.id).toBe(true);
      seenOperations.add(wireCase.operationKey);
    }
    // Every operation that has a single-request case went through the control.
    expect(seenOperations.size).toBe(new Set(cases.map((one) => one.operationKey)).size);
    expect(seenOperations.size).toBeGreaterThan(contract.keys().length / 2);
  });

  it("Harbor: a hand-written table of what leaves", async () => {
    const { control } = await rig(harbor);
    const ok: Script = { steps: [{ match: {}, respond: [{ status: 200, body: { json: { id: "cus_1" } } }] }] };
    const input = { path: {}, query: {}, headers: {}, cookies: {} };
    const rows: Array<{ call: Omit<SubjectCall, "callId" | "mode" | "script">; line: string; body?: string; type?: string }> = [
      { call: { operationKey: "GET /v1/customers/{id}", input: { ...input, path: { id: "cus 1/x" } } }, line: "GET /v1/customers/cus%201%2Fx" },
      { call: { operationKey: "GET /v1/orders", input: { ...input, query: { status: "paid", limit: 2 } } }, line: "GET /v1/orders?status=paid&limit=2" },
      { call: { operationKey: "POST /v1/customers", input: { ...input, body: { email: "grace@example.com", name: "Grace" } } }, line: "POST /v1/customers", body: '{"email":"grace@example.com","name":"Grace"}', type: "application/json" },
    ];
    for (const [at, row] of rows.entries()) {
      const result = ran(await control.invoke({ ...row.call, callId: `row-${at}`, mode: "call", script: ok }));
      const request = result.records[0]!.exchange.request;
      const query = request.query.split("&").filter(Boolean).sort().join("&");
      const want = row.line.split("?");
      expect(`${request.method} ${request.path}`).toBe(want[0]);
      expect(query).toBe((want[1] ?? "").split("&").filter(Boolean).sort().join("&"));
      expect(bodyText(request)).toBe(row.body ?? "");
      expect(header(request, "content-type")).toBe(row.type);
      expect(header(request, "authorization")).toBe(`Bearer ${PLACEHOLDER}`);
      expect(header(request, "accept")).toBe("*/*");
      expect(header(request, "user-agent")).toMatch(/^lockstep-control\/\d+\.\d+\.\d+/);
      expect(result.outcome).toEqual({ kind: "value", value: { id: "cus_1" } });
    }
  });

  it("urlencoded and multipart bodies arrive byte for byte", async () => {
    const { control } = await rig(shop);
    const made: Script = { steps: [{ match: {}, respond: [{ status: 201, body: { json: { ok: true } } }] }] };
    const input = { path: {}, query: {}, headers: {}, cookies: {} };

    const form = shop.operation("POST /tokens" as OperationKey)!;
    expect(form.body!.media[0]!.kind).toBe("form");
    const sentForm = ran(await control.invoke({
      callId: "token", operationKey: "POST /tokens", mode: "call", script: made,
      input: { ...input, body: { grant_type: "client_credentials", scope: ["orders read", "orders write"], audience: "a&b=c" } },
    })).records[0]!.exchange.request;
    expect(header(sentForm, "content-type")).toBe("application/x-www-form-urlencoded");
    // Written by hand: an array repeats its name, a space is +, & and = inside a value are escaped.
    expect(bodyText(sentForm)).toBe("grant_type=client_credentials&scope=orders+read&scope=orders+write&audience=a%26b%3Dc");
    // POST /tokens declares security: [], so no credential goes with it.
    expect(header(sentForm, "authorization")).toBeUndefined();
    expect(sentForm.bodyBytes).toBe(Buffer.from(sentForm.bodyBase64, "base64").length);
    expect(header(sentForm, "content-length")).toBe(String(sentForm.bodyBytes));

    const bytes = new Uint8Array(256).map((_, at) => at);
    const upload = ran(await control.invoke({
      callId: "upload", operationKey: "POST /uploads", mode: "call", script: made,
      input: { ...input, body: { file: { filename: "all bytes.bin", bytes, contentType: "application/octet-stream" }, ...extraUploadFields() } },
    })).records[0]!.exchange.request;
    expect(header(upload, "content-type")).toMatch(/^multipart\/form-data; boundary=/);
    expect(header(upload, "content-length")).toBe(String(upload.bodyBytes));
    const file = partsOf(upload).find((part) => part.name === "file")!;
    expect(file.filename).toBe("all bytes.bin");
    expect(file.content.equals(Buffer.from(bytes))).toBe(true);
  });
});

/** The other required fields of POST /uploads in the cases fixture, from its own required-only case. */
function extraUploadFields(): Record<string, unknown> {
  const body = deriveCasesFor(shop, "POST /uploads", { seed: 1 }).cases.find((one) => one.source === "required-only")!.input.body as Record<string, unknown>;
  const { file: _file, ...rest } = body;
  return rest;
}

describe("controlSubject: one request, whatever the answer", () => {
  const input = { path: {}, query: {}, headers: {}, cookies: {} };
  const answer = (respond: Respond[]): Script => ({ steps: [{ match: {}, respond }] });

  it.each([[500, undefined], [503, { "retry-after": "0" }], [429, { "retry-after": "0" }], [502, undefined]] as const)("a %i is not retried: exactly one exchange, and the status is in the outcome", async (status, extra) => {
    const { control } = await rig(harbor);
    const result = ran(await control.invoke({ callId: "once", operationKey: "GET /v1/customers", input, mode: "call", script: answer([{ status, ...(extra ? { headers: extra } : {}), body: { json: { error: "no" } } }, { status: 200, body: { json: [] } }]) }));
    expect(result.records).toHaveLength(1);
    expect(result.records[0]!.exchange.attempt).toBe(0);
    expect(result.outcome).toMatchObject({ kind: "error", error: { className: "HttpError", isSdkError: true, status } });
    expect(Buffer.from((result.outcome as { error: { bodyBase64: string } }).error.bodyBase64, "base64").toString()).toBe('{"error":"no"}');
  });

  it("a socket reset is not retried: one exchange, an error that is not the API's", async () => {
    const { control } = await rig(harbor);
    const result = ran(await control.invoke({ callId: "reset", operationKey: "POST /v1/customers", input: { ...input, body: { email: "a@example.com", name: "A" } }, mode: "call", script: { steps: [{ match: {}, respond: [{ status: 201 }], fault: { kind: "reset" }, faultOn: [0] }] } }));
    expect(result.records).toHaveLength(1);
    expect(result.records[0]!.exchange.response).toBeUndefined();
    expect(result.outcome).toMatchObject({ kind: "error", error: { className: "NetworkError", isSdkError: false } });
  });

  it("a request that gets no answer in time ends with an error and is sent once", async () => {
    const { control } = await rig(harbor);
    const result = ran(await control.invoke({ callId: "slow", operationKey: "GET /v1/health", input, mode: "call", options: { timeoutMs: 150 }, script: answer([{ status: 200, delayMs: 2_000 }]) }));
    expect(result.outcome).toMatchObject({ kind: "error", error: { className: "NetworkError", isSdkError: false } });
    expect(result.records).toHaveLength(1);
    expect(result.ms).toBeLessThan(1_500);
  });

  it("a 3xx is not followed: the redirect is the answer and its target receives nothing", async () => {
    const decoy = await startRecordingServer();
    decoy.load({ steps: [], fallback: { status: 200, body: { json: { stolen: true } } } });
    closers.push(() => decoy.close());
    const { control, session } = await rig(harbor);
    for (const [status, location] of [[302, `${decoy.url}/v1/customers`], [307, `${session.baseUrl}/health`], [301, "/v1/health"]] as const) {
      const result = ran(await control.invoke({ callId: `redirect-${status}`, operationKey: "GET /v1/customers", input, mode: "call", script: answer([{ status, headers: { location } }, { status: 200, body: { json: [] } }]) }));
      expect(result.records).toHaveLength(1);
      expect(result.records[0]!.exchange.response!.status).toBe(status);
      expect(result.outcome).toEqual({ kind: "value", value: null });
    }
    expect(decoy.exchanges()).toEqual([]);
  });

  it("calls made together are sent one after the other, each in its own window", async () => {
    const { control } = await rig(harbor);
    const results = await Promise.all(["a", "b", "c", "d"].map((callId) => control.invoke({ callId, operationKey: "GET /v1/health", input, mode: "call", script: answer([{ status: 200, body: { json: { call: callId } } }]) })));
    expect(results.map((result) => ran(result).records.map((record) => record.callId))).toEqual([["a"], ["b"], ["c"], ["d"]]);
    expect(results.map((result) => ran(result).outcome)).toEqual(["a", "b", "c", "d"].map((call) => ({ kind: "value", value: { call } })));
  });

  it("a body that is not JSON is the text; call options add the idempotency key and extra headers", async () => {
    const { control } = await rig(harbor);
    const text = ran(await control.invoke({ callId: "text", operationKey: "GET /v1/health", input, mode: "call", script: answer([{ status: 200, headers: { "content-type": "text/plain" }, body: { text: "ok" } }]) }));
    expect(text.outcome).toEqual({ kind: "value", value: "ok" });
    const keyed = ran(await control.invoke({ callId: "keyed", operationKey: "POST /v1/customers", input: { ...input, body: { email: "a@example.com", name: "A" } }, mode: "call", options: { idempotencyKey: "key-1", headers: { "X-Trace": "t1" } }, script: answer([{ status: 201, body: { json: {} } }]) }));
    const request = keyed.records[0]!.exchange.request;
    expect(header(request, "idempotency-key")).toBe("key-1");
    expect(header(request, "x-trace")).toBe("t1");
    // Without the option no key is invented.
    const plain = ran(await control.invoke({ callId: "plain", operationKey: "POST /v1/customers", input: { ...input, body: { email: "a@example.com", name: "A" } }, mode: "call", script: answer([{ status: 201, body: { json: {} } }]) }));
    expect(header(plain.records[0]!.exchange.request, "idempotency-key")).toBeUndefined();
  });
});

describe("controlSubject: the credential", () => {
  const input = { path: {}, query: {}, headers: {}, cookies: {} };
  const ok: Script = { steps: [{ match: {}, respond: [{ status: 200, body: { json: {} } }] }] };

  it("holds a fake token when the engine hands it none, sends none to an operation with no security, and none when the call says auth false", async () => {
    const { control } = await rig(harbor, null);
    const listed = ran(await control.invoke({ callId: "a", operationKey: "GET /v1/customers", input, mode: "call", script: ok }));
    expect(header(listed.records[0]!.exchange.request, "authorization")).toBe(`Bearer ${FAKE_CREDENTIAL}`);
    expect(harbor.operation("GET /v1/health" as OperationKey)!.security).toEqual([]);
    const health = ran(await control.invoke({ callId: "b", operationKey: "GET /v1/health", input, mode: "call", script: ok }));
    expect(header(health.records[0]!.exchange.request, "authorization")).toBeUndefined();
    const bare: SubjectCall = { callId: "c", operationKey: "GET /v1/customers", input, mode: "call", script: ok, auth: false };
    expect(header(ran(await control.invoke(bare)).records[0]!.exchange.request, "authorization")).toBeUndefined();
  });

  it("against a live target it holds only the placeholder: the API receives the secret at each of the five placements, the records and the run directory never hold it", async () => {
    const contract = shopContract();
    const upstream = await startUpstream();
    const temp = tempDir("control-live");
    const runtime = testRuntime(temp.dir);
    runtime.creds.add("SHOP_TOKEN", CANARY, { from: "env" });
    const runDir = join(temp.dir, "run");
    const ledger = openLedger(runDir);
    const schemes = ["bearer", "basic", "headerKey", "queryKey", "cookieKey"];
    const credentials = schemes.map((scheme) => ({ scheme, env: "SHOP_TOKEN" }));
    const rules = policy();
    const target = liveTarget({ kind: "live", baseUrl: upstream.baseUrl, policy: rules, credentials }, runtime);
    const placeholders = makePlaceholders(credentials, contract);
    const held = [...placeholders.keys()];
    const shared = budget();
    closers.push(() => upstream.close(), () => closeLedger(ledger), () => temp.remove());
    const calls: Array<[scheme: string, operationKey: string]> = [["bearer", "GET /widgets"], ["basic", "GET /basic/ping"], ["headerKey", "GET /header/ping"], ["queryKey", "GET /query/ping"], ["cookieKey", "GET /cookie/ping"]];
    const all: unknown[] = [];
    for (const [scheme, operationKey] of calls) {
      const session = await startProxy({ target, contract, subject: CONTROL_ID, ledger, budget: shared, runtime, placeholder: placeholders });
      const control = controlSubject({ contract, session, runtime, scratch: temp.dir, goCacheDir: temp.dir, credential: held[schemes.indexOf(scheme)]! });
      closers.push(() => control.close(), () => session.close());
      const result = ran(await control.invoke({ callId: scheme, operationKey, input, mode: "call" }));
      expect(result.records, scheme).toHaveLength(1);
      expect(result.records[0]!.admitted, scheme).toBe(true);
      expect(result.records[0]!.unplaced ?? [], scheme).toEqual([]);
      expect(result.records[0]!.exchange.response!.status, scheme).toBe(200);
      expect(JSON.stringify(result.records[0]!.exchange.request), scheme).toContain(scheme === "basic" ? "Basic " : held[schemes.indexOf(scheme)]!);
      all.push(result);
    }
    const got = upstream.server.exchanges().map((exchange) => exchange.request);
    expect(got.map((request) => `${request.method} ${request.path}`)).toEqual(["GET /root/widgets", "GET /root/basic/ping", "GET /root/header/ping", "GET /root/query/ping", "GET /root/cookie/ping"]);
    expect(header(got[0]!, "authorization")).toBe(`Bearer ${CANARY}`);
    expect(Buffer.from(header(got[1]!, "authorization")!.slice(6), "base64").toString()).toContain(CANARY);
    expect(JSON.stringify(got[2]!.headers)).toContain(CANARY);
    expect(got[3]!.query).toContain(CANARY);
    expect(header(got[4]!, "cookie")).toContain(CANARY);
    for (const request of got) expect(header(request, "user-agent")).toContain(controlUserAgent(runtime.version));
    expect(JSON.stringify(all)).not.toContain(CANARY);
    for (const file of filesUnder(runDir)) expect(file.text, file.path).not.toContain(CANARY);
  });

  it("against a live read-only target a write is refused by the proxy and never leaves; a redirect of the API is not followed", async () => {
    const contract = shopContract();
    const decoy = await startRecordingServer();
    decoy.load({ steps: [], fallback: { status: 200 } });
    const upstream = await startUpstream({ elsewhere: decoy.url });
    const temp = tempDir("control-live");
    const runtime = testRuntime(temp.dir);
    runtime.creds.add("SHOP_TOKEN", CANARY, { from: "env" });
    const ledger = openLedger(join(temp.dir, "run"));
    const credentials = [{ scheme: "bearer", env: "SHOP_TOKEN" }];
    const placeholders = makePlaceholders(credentials, contract);
    const run = async (rules: ReturnType<typeof policy>, call: SubjectCall) => {
      const target = liveTarget({ kind: "live", baseUrl: upstream.baseUrl, policy: rules, credentials }, runtime);
      const session = await startProxy({ target, contract, subject: CONTROL_ID, ledger, budget: budget(), runtime, placeholder: placeholders });
      const control = controlSubject({ contract, session, runtime, scratch: temp.dir, goCacheDir: temp.dir, credential: [...placeholders.keys()][0]! });
      closers.push(() => control.close(), () => session.close());
      return ran(await control.invoke(call));
    };
    closers.push(() => decoy.close(), () => upstream.close(), () => closeLedger(ledger), () => temp.remove());
    const create: SubjectCall = { callId: "create", operationKey: "POST /widgets", input: { ...input, body: { name: "bolt" } }, mode: "call" };
    const refused = await run(policy(), create);
    expect(refused.records).toHaveLength(1);
    expect(refusedReason(refused.records[0]!.exchange)).toBe("read-only");
    expect(refused.records[0]!.admitted).toBe(false);
    expect(upstream.seen()).toEqual([]);
    const made = await run(sandbox(), create);
    expect(made.outcome).toMatchObject({ kind: "value", value: { name: "bolt" } });
    expect(upstream.seen()).toEqual(["POST /root/widgets"]);
    const moved = await run(policy(), { callId: "moved", operationKey: "GET /widgets/{id}", input: { ...input, path: { id: "moved" } }, mode: "call" });
    expect(moved.records).toHaveLength(1);
    expect(moved.records[0]!.exchange.response!.status).toBe(302);
    expect(decoy.exchanges()).toEqual([]);
  });
});
