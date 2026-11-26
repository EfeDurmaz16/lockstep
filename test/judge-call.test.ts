import { afterEach, describe, expect, it } from "vitest";
import { deriveCases } from "../src/cases/derive.js";
import { wireRequestOf } from "../src/cases/values.js";
import type { WireCase } from "../src/cases/types.js";
import { openContract } from "../src/contract/doc.js";
import { PLANTED_HEADER } from "../src/contract/marks.js";
import { placementsOf } from "../src/contract/security.js";
import type { ContractOperation } from "../src/contract/types.js";
import { isRefusal, judgeCall } from "../src/judge/index.js";
import type { JudgeContext } from "../src/judge/types.js";
import type { SubjectSpec } from "../src/subjects/types.js";
import { closeLedger, openLedger } from "../src/targets/ledger.js";
import { refusedReason, refusedRespond } from "../src/targets/policy.js";
import { startProxy } from "../src/targets/proxy.js";
import type { EvidenceRecord, ProxySession, Target } from "../src/targets/types.js";
import type { WireRequest } from "../src/wirekit/exchange.js";
import type { Outcome } from "../src/wirekit/protocol.js";
import { budget, tempDir, testRuntime } from "./fixtures/targets/harness.js";

// The pieces of the engine wired end to end, with nothing mocked: a case derived from the contract,
// its script loaded into a proxy session on a real socket, a sender that follows the case (or lies),
// and judgeCall over the records the session returns.

const contract = openContract("test/fixtures/cases/shop.yaml");
const cases = deriveCases(contract, { seed: 1 }).cases;
const closers: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** Never asked: every call below is answered by the script of its case. */
const noTarget: Target = {
  spec: { kind: "stand-in" },
  deterministic: true,
  writable: true,
  responseBlame: "standin",
  respond: async () => refusedRespond("fault", "no script step matched"),
  health: async () => ({ ok: true, detail: "scripts only" }),
  close: async () => {},
};

async function session(subject: string): Promise<ProxySession> {
  const temp = tempDir("judge-call");
  const ledger = openLedger(temp.dir);
  const made = await startProxy({ target: noTarget, contract, subject, ledger, budget: budget(), runtime: testRuntime(temp.dir) });
  closers.push(() => made.close(), () => closeLedger(ledger), () => temp.remove());
  return made;
}

const TS: SubjectSpec = {
  id: "ts", target: "ts", source: "generated", root: "", findingSubject: "sdk:typescript", blame: "sdk",
  capabilities: { pager: "walks", responseMap: "identity", bodyComplete: true, modes: ["call", "iterate"] },
  idempotency: "never",
};
const CONTROL: SubjectSpec = { ...TS, id: "control", target: "control", source: "engine", findingSubject: "control", blame: "lockstep" };

function ctxOf(wireCase: WireCase, subject: SubjectSpec): JudgeContext {
  return {
    contract, tool: "check", subject, case: wireCase, built: wireCase.built,
    call: { callId: wireCase.id, operationKey: wireCase.operationKey, input: wireCase.input, mode: wireCase.mode },
    target: { kind: "stand-in", deterministic: true, responseBlame: "standin" },
    redact: (text) => text,
  };
}

/** The credential of the operation's first security alternative, put where the contract says. */
function withCredential(operation: ContractOperation, request: WireRequest): WireRequest {
  const headers = request.headers.map(([name, value]): [string, string] => [name, value]);
  let query = request.query;
  for (const place of placementsOf(operation.security[0] ?? { schemes: [] })) {
    if (place.in === "header") headers.push([place.name.toLowerCase(), place.scheme === "bearer" ? "Bearer wiring-token" : place.scheme === "basic" ? `Basic ${Buffer.from("user:wiring-token").toString("base64")}` : "wiring-token"]);
    else if (place.in === "query") query = `${query ? `${query}&` : ""}${encodeURIComponent(place.name)}=wiring-token`;
    else headers.push(["cookie", `${place.name}=wiring-token`]);
  }
  return { ...request, headers, query };
}

/** Sends one request the way a client following the document would, optionally changed first. */
async function send(made: ProxySession, wireCase: WireCase, change: (request: WireRequest) => WireRequest = (request) => request): Promise<{ records: EvidenceRecord[]; outcome: Outcome }> {
  const operation = contract.operation(wireCase.operationKey as ContractOperation["key"])!;
  const request = change(withCredential(operation, wireRequestOf(operation, wireCase.input)));
  made.begin(wireCase.id, wireCase.respond, { caseId: wireCase.id });
  const body = Buffer.from(request.bodyBase64, "base64");
  const response = await fetch(`${made.baseUrl}${request.path}${request.query ? `?${request.query}` : ""}`, {
    method: request.method,
    headers: request.headers.map(([name, value]): [string, string] => [name, value]),
    ...(body.length ? { body } : {}),
  });
  const text = await response.text();
  const records = await made.end();
  let value: unknown = text;
  try {
    value = JSON.parse(text);
  } catch {
    // not JSON: the text is the value
  }
  return { records, outcome: { kind: "value", value } };
}

const byId = (id: string): WireCase => {
  const found = cases.find((one) => one.id === id);
  if (!found) throw new Error(`no case ${id}`);
  return found;
};

describe("judgeCall over a case, a proxy session and a sender", () => {
  it("a sender that follows the case is proven on every single-request case, as subject and as control", async () => {
    const made = await session("ts");
    const single = cases.filter((one) => one.mode === "call");
    expect(single.length).toBeGreaterThan(15);
    for (const wireCase of single) {
      const { records, outcome } = await send(made, wireCase);
      expect(records, wireCase.id).toHaveLength(1);
      const judged = judgeCall(records, outcome, ctxOf(wireCase, TS));
      expect(judged.findings.map((finding) => `${wireCase.id}: ${finding.code} ${finding.claim}`)).toEqual([]);
      expect({ id: wireCase.id, proven: judged.proven, errorPathOnly: judged.errorPathOnly }).toEqual({ id: wireCase.id, proven: true, errorPathOnly: false });
      expect(judged.stages.attempts, wireCase.id).toBe("pass");
      expect(judged.stages.route, wireCase.id).toBe("pass");
      const control = judgeCall(records, undefined, ctxOf(wireCase, CONTROL));
      expect(control.findings, wireCase.id).toEqual([]);
      expect(control.proven, wireCase.id).toBe(true);
      expect(control.stages.decode, wireCase.id).toBe("not-applicable");
    }
  });

  it("a dropped body field is a request finding with the replay command of the case, and the call is not proven", async () => {
    const made = await session("ts");
    const wireCase = byId("POST /orders#required-only");
    const sentBody = wireCase.input.body as Record<string, unknown>;
    const dropped = Object.keys(sentBody)[0]!;
    const { records, outcome } = await send(made, wireCase, (request) => {
      const body = JSON.parse(Buffer.from(request.bodyBase64, "base64").toString("utf8")) as Record<string, unknown>;
      delete body[dropped];
      const bytes = Buffer.from(JSON.stringify(body));
      return { ...request, bodyBase64: bytes.toString("base64"), bodyBytes: bytes.length };
    });
    const judged = judgeCall(records, outcome, ctxOf(wireCase, TS));
    expect(judged.proven).toBe(false);
    expect(judged.stages.body).toBe("fail");
    const codes = judged.findings.map((finding) => finding.code);
    expect(codes.some((code) => code.startsWith("LS-REQ-BODY"))).toBe(true);
    for (const finding of judged.findings) {
      expect(finding.blame).toBe("sdk");
      expect(finding.repro?.command).toBe(`lockstep replay 'POST /orders#required-only' --subject ts`);
      expect(finding.evidence.some((row) => row.class === "executed-wire" && row.exchange === records[0]!.exchange.seq)).toBe(true);
    }
    // The same records judged as the control's own are the engine's fault and never a subject's.
    expect(judgeCall(records, undefined, ctxOf(wireCase, CONTROL)).findings.every((finding) => finding.blame === "lockstep")).toBe(true);
  });

  it("a returned value with another id is a decode finding that carries the returned value as evidence", async () => {
    const made = await session("ts");
    const wireCase = byId("GET /orders/{id}#required-only");
    const { records, outcome } = await send(made, wireCase);
    const value = (outcome as Extract<Outcome, { kind: "value" }>).value as Record<string, unknown>;
    expect(typeof value.id).toBe("string");
    const judged = judgeCall(records, { kind: "value", value: { ...value, id: "another" } }, ctxOf(wireCase, TS));
    expect(judged.findings.map((finding) => [finding.code, finding.kind])).toEqual([["LS-DEC-VALUE-CHANGED", "wrong-id"]]);
    expect(judged.findings[0]!.evidence.map((row) => row.class)).toContain("executed-result");
    expect(judged.findings[0]!.evidence.find((row) => row.class === "executed-result")!.excerpt).toContain("another");
    expect(judged.stages.decode).toBe("fail");
    expect(judged.proven).toBe(false);
  });

  it("a POST sent twice in one window is a double send, and both exchanges are in the window", async () => {
    const made = await session("ts");
    const wireCase = byId("POST /payments#required-only");
    const operation = contract.operation(wireCase.operationKey as ContractOperation["key"])!;
    const request = withCredential(operation, wireRequestOf(operation, wireCase.input));
    made.begin(wireCase.id, wireCase.respond, { caseId: wireCase.id });
    let text = "";
    for (let n = 0; n < 2; n += 1) {
      const response = await fetch(`${made.baseUrl}${request.path}`, { method: "POST", headers: request.headers.map(([name, value]): [string, string] => [name, value]), body: Buffer.from(request.bodyBase64, "base64") });
      text = await response.text();
    }
    const records = await made.end();
    expect(records).toHaveLength(2);
    const judged = judgeCall(records, { kind: "value", value: JSON.parse(text) as unknown }, ctxOf(wireCase, TS));
    expect(judged.findings.map((finding) => finding.code)).toContain("LS-ATT-UNSAFE-REPEATED");
    expect(judged.stages.attempts).toBe("fail");
    expect(judged.proven).toBe(false);
  });

  it("the pages case: a sender that walks every page is proven, one that stops after the first drops items", async () => {
    const made = await session("ts");
    const wireCase = byId("GET /orders#required-only:pages");
    const operation = contract.operation(wireCase.operationKey as ContractOperation["key"])!;
    const first = withCredential(operation, wireRequestOf(operation, wireCase.input));
    const headers = first.headers.map(([name, value]): [string, string] => [name, value]);
    made.begin(wireCase.id, wireCase.respond, { caseId: wireCase.id });
    const scheme = operation.node.pagination!.value.scheme;
    if (scheme.kind !== "cursor") throw new Error("the fixture pages by cursor");
    const input = scheme.in.name;
    const items: unknown[] = [];
    let query = first.query;
    for (let page = 0; page < 10; page += 1) {
      const body = (await (await fetch(`${made.baseUrl}${first.path}${query ? `?${query}` : ""}`, { headers })).json()) as Record<string, unknown>;
      const rows = Object.values(body).find((entry) => Array.isArray(entry)) as unknown[];
      items.push(...rows);
      const cursor = Object.values(body).find((entry) => typeof entry === "string" && entry !== "");
      if (cursor === undefined) break;
      query = `${first.query ? `${first.query}&` : ""}${encodeURIComponent(input)}=${encodeURIComponent(String(cursor))}`;
    }
    const records = await made.end();
    expect(records).toHaveLength(wireCase.expect.request.maxAttempts);
    const ctx = ctxOf(wireCase, TS);
    const whole = judgeCall(records, { kind: "value", value: items, items, pages: records.length }, ctx);
    expect(whole.findings.map((finding) => `${finding.code} ${finding.claim}`)).toEqual([]);
    expect(whole.proven).toBe(true);
    const cut = judgeCall(records, { kind: "value", value: items.slice(0, 2), items: items.slice(0, 2), pages: 1 }, ctx);
    expect(cut.findings.map((finding) => finding.code)).toEqual(["LS-DEC-ITEMS-DROPPED"]);
    expect(cut.proven).toBe(false);
  });

  it("a request no script step answers gets the target's 599: the judge and the policy both read it as not sent, and nothing is proven", async () => {
    const made = await session("ts");
    const wireCase = byId("GET /orders/{id}#required-only");
    made.begin(wireCase.id, undefined, { caseId: wireCase.id });
    const response = await fetch(`${made.baseUrl}/orders/x`, { headers: [["authorization", "Bearer wiring-token"]] });
    await response.text();
    const records = await made.end();
    expect(response.status).toBe(599);
    expect(refusedReason(records[0]!.exchange)).toBe("fault");
    expect(isRefusal(records[0]!.exchange)).toBe(true);
    const judged = judgeCall(records, { kind: "error", error: { className: "ApiError", message: "599", isSdkError: true, status: 599 } }, ctxOf(wireCase, TS));
    expect(judged).toMatchObject({ findings: [], proven: false, errorPathOnly: false });
    expect(judged.stages.attempts).toBe("skipped");
    expect(judged.stages.decode).toBe("skipped");
  });

  it("a credential placeholder the proxy saw where the contract names none is LS-REQ-AUTH-PLACEMENT, once per place", async () => {
    const made = await session("ts");
    const wireCase = byId("GET /orders/{id}#required-only");
    const { records, outcome } = await send(made, wireCase);
    // The proxy writes `unplaced` (test/targets-live.test.ts proves it does); here the judge reads it.
    const marked = records.map((record) => ({ ...record, unplaced: ["query:api_key", "body"] }));
    const judged = judgeCall(marked, outcome, ctxOf(wireCase, TS));
    expect(judged.findings.map((finding) => [finding.code, finding.blame])).toEqual([["LS-REQ-AUTH-PLACEMENT", "sdk"], ["LS-REQ-AUTH-PLACEMENT", "sdk"]]);
    expect(judged.findings[0]!.claim).toContain("query:api_key");
    expect(judged.stages.security).toBe("fail");
    expect(judged.proven).toBe(false);
  });

  it("an answer that breaks the contract is the answer's finding: what the subject did with it is not judged", async () => {
    const made = await session("ts");
    const wireCase = byId("GET /orders/{id}#required-only");
    const { records } = await send(made, wireCase);
    const body = JSON.parse(Buffer.from(records[0]!.exchange.response!.bodyBase64, "base64").toString("utf8")) as Record<string, unknown>;
    const broken = Buffer.from(JSON.stringify({ ...body, id: 7 })).toString("base64");
    const bad: EvidenceRecord[] = [{ ...records[0]!, exchange: { ...records[0]!.exchange, response: { ...records[0]!.exchange.response!, bodyBase64: broken } } }];
    const threw: Outcome = { kind: "error", error: { className: "DecodeError", isSdkError: true, message: "id is not a string" } };
    const judged = judgeCall(bad, threw, ctxOf(wireCase, TS));
    expect(judged.findings.map((finding) => [finding.code, finding.blame])).toEqual([["LS-RES-SCHEMA", "standin"]]);
    expect(judged.stages.decode).toBe("skipped");
    expect(judged.proven).toBe(false);
    // The same throw on the answer as it was sent is the subject's.
    expect(judgeCall(records, threw, ctxOf(wireCase, TS)).findings.map((finding) => [finding.code, finding.blame])).toEqual([["LS-DEC-THREW-ON-SUCCESS", "sdk"]]);
  });

  it("a planted fault answer is not judged as the target's answer; without the mark the same answer is", async () => {
    const made = await session("ts");
    const wireCase = byId("GET /orders/{id}#required-only");
    const { records, outcome } = await send(made, wireCase);
    const first = records[0]!.exchange;
    const answer = (planted: boolean): EvidenceRecord => ({
      ...records[0]!,
      exchange: { ...first, seq: first.seq - 1, response: { ...first.response!, status: 503, headers: planted ? [[PLANTED_HEADER, "1"]] : [], bodyBase64: "", bodyBytes: 0 } },
    });
    const withMark = judgeCall([answer(true), records[0]!], outcome, ctxOf(wireCase, TS));
    expect(withMark.findings.filter((finding) => finding.code.startsWith("LS-RES-"))).toEqual([]);
    expect(withMark.stages.status).toBe("pass");
    const without = judgeCall([answer(false), records[0]!], outcome, ctxOf(wireCase, TS));
    expect(without.findings.map((finding) => finding.code)).toContain("LS-RES-STATUS-UNDECLARED");
  });

  it("an empty window is neither proven nor an error path", () => {
    const wireCase = byId("GET /orders#required-only");
    expect(judgeCall([], { kind: "value", value: {} }, ctxOf(wireCase, TS))).toMatchObject({ findings: [], proven: false, errorPathOnly: false });
  });
});
