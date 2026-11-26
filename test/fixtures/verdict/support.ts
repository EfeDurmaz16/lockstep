// Shared by the verdict tests. Test only: nothing under src imports this file.
//
// The contract is the real one (openContract on orders.yaml). Calls, judged calls and findings are
// built by hand, because the functions under test are pure functions over that data; findings go
// through the kernel's makeFinding so fingerprints are the real ones.
import { fileURLToPath } from "node:url";
import { makeFinding } from "../../../src/findings/fingerprint.js";
import type { Finding } from "../../../src/findings/types.js";
import { openContract } from "../../../src/contract/doc.js";
import type { Contract } from "../../../src/contract/types.js";
import type { CheckPlan, RunManifest } from "../../../src/engine/types.js";
import type { JudgedCall, JudgeStage, StageState } from "../../../src/judge/types.js";
import type { NotProvable, SubjectSpec } from "../../../src/subjects/types.js";
import type { Coverage, CoverageCall } from "../../../src/verdict/types.js";

export const SPEC = fileURLToPath(new URL("./orders.yaml", import.meta.url));
export const contract: Contract = openContract(SPEC);
/** Document order. */
export const KEYS = contract.keys() as readonly string[];
export const TODAY = "2026-11-25";

export function subject(id: string, over: Partial<SubjectSpec> = {}): SubjectSpec {
  const target = (id === "python-async" ? "python" : id) as SubjectSpec["target"];
  const findingSubject: Record<string, string> = { ts: "sdk:typescript", python: "sdk:python", "python-async": "sdk:python", go: "sdk:go", cli: "kit:cli", mcp: "kit:mcp-server", control: "control", docs: "docs" };
  const blame: Record<string, SubjectSpec["blame"]> = { cli: "cli", mcp: "mcp", control: "lockstep", docs: "docs" };
  return {
    id,
    target,
    source: id === "control" ? "engine" : "generated",
    root: id === "control" ? "" : "/kit",
    findingSubject: findingSubject[id] ?? `sdk:${id}`,
    blame: blame[id] ?? "sdk",
    capabilities: { pager: "walks", responseMap: "identity", bodyComplete: true, modes: ["call", "iterate"] },
    idempotency: "never",
    ...over,
  };
}

export const SIX = ["ts", "python", "python-async", "go", "cli", "mcp"] as const;

export function plan(subjects: readonly string[] = SIX, over: Partial<CheckPlan> = {}): CheckPlan {
  return {
    contract,
    subjects: subjects.map((id) => subject(id)),
    target: { kind: "stand-in" } as CheckPlan["target"],
    cases: { schema: "lockstep.cases/v1", contract: contract.digest, cases: [], skipped: [] },
    flows: { flows: [], unplanned: [] },
    seed: 1,
    runDir: "/run",
    requestsPlanned: { read: 0, write: 0 },
    ...over,
  };
}

const STAGES: JudgeStage[] = ["route", "security", "headers", "query", "body", "status", "content-type", "response-body", "attempts", "decode", "flow"];

export function stages(state: StageState, over: Partial<Record<JudgeStage, StageState>> = {}): Record<JudgeStage, StageState> {
  return { ...(Object.fromEntries(STAGES.map((stage) => [stage, state])) as Record<JudgeStage, StageState>), ...over };
}

export const PROVEN: JudgedCall = { findings: [], stages: stages("pass", { flow: "not-applicable" }), proven: true, errorPathOnly: false };
export const ERROR_PATH: JudgedCall = { findings: [], stages: stages("pass", { decode: "not-applicable", flow: "not-applicable" }), proven: false, errorPathOnly: true };

let n = 0;
/** One call that ran (no recorded exchange is needed: coverage reads the judgement). */
export function ran(subjectId: string, operationKey: string, judged?: JudgedCall): CoverageCall {
  return {
    subject: subjectId,
    call: { callId: `call-${n++}`, operationKey, input: { path: {}, query: {}, headers: {}, cookies: {} } as CoverageCall["call"]["input"], mode: "call" },
    result: { kind: "ran", outcome: { kind: "value", value: {} }, records: [], ms: 1 },
    ...(judged ? { judged } : {}),
  };
}

export function notProvable(subjectId: string, operationKey: string, reason: NotProvable, detail = "detail"): CoverageCall {
  return {
    subject: subjectId,
    call: { callId: `call-${n++}`, operationKey, input: { path: {}, query: {}, headers: {}, cookies: {} } as CoverageCall["call"]["input"], mode: "call" },
    result: { kind: "not-provable", reason, detail },
  };
}

export function finding(over: Partial<Omit<Finding, "fingerprint" | "evidenceClass">> = {}): Finding {
  return makeFinding({
    code: "LS-REQ-BODY-FIELD-DROPPED",
    tool: "check",
    kind: "body-field-dropped",
    claim: "Request body lacks a field the caller gave on POST /orders (body total): expected 1200, observed nothing.",
    blame: "sdk",
    subject: "sdk:python",
    operationKey: "POST /orders",
    evidence: [{ class: "executed-wire", source: "sdk:python", exchange: 0, excerpt: 'POST /v1/orders body {"id":"ord_1"}' }],
    severity: "high",
    confidence: "certain",
    repro: { command: "lockstep replay 'POST /orders#required-only' --subject python", seed: 1 },
    fix: { summary: "SDK: send every field the caller gave." },
    anchors: ["body:total"],
    ...over,
  });
}

/** A retyped Order.total as the response judge reports it through one subject on one operation. */
export function retyped(operationKey: string, source: string, exchange = 0): Finding {
  return finding({
    code: "LS-RES-SCHEMA",
    kind: "response-schema",
    claim: `Response body breaks its declared schema on ${operationKey} (body total): expected integer, observed string [type at #/components/schemas/Order/properties/total/type].`,
    blame: "api",
    subject: "api",
    operationKey,
    confidence: source === "control" ? "high" : "medium",
    evidence: [
      { class: "executed-wire", source, exchange, excerpt: `${operationKey} -> HTTP 200 application/json {"id":"ord_1","total":"1200"}` },
      { class: "declared", source: "spec", file: "orders.yaml", anchor: "#/components/schemas/Order/properties/total/type" },
    ],
    repro: { command: `lockstep replay '${operationKey}#required-only' --subject control`, curl: `curl -X GET "$LOCKSTEP_BASE_ORIGIN"/v1/orders -H "authorization: Bearer $LOCKSTEP_TOKEN"` },
    fix: { summary: "API: return the declared type. Spec: declare what the API returns." },
    anchors: ["schema:#/components/schemas/Order/properties/total/type", "keyword:type", "body:total"],
  });
}

export function manifest(over: Partial<RunManifest> = {}): RunManifest {
  return {
    schema: "lockstep.run/v1",
    runId: "run-1",
    lockstep: "0.2.0",
    startedAt: "2026-11-25T10:00:00.000Z",
    seed: 1,
    contract: contract.digest,
    subjects: SIX.map((id) => {
      const spec = subject(id);
      return { id: spec.id, source: spec.source, findingSubject: spec.findingSubject };
    }),
    target: { kind: "stand-in" },
    requests: { sent: 24, refused: 0, byMethod: { GET: 12, POST: 12 } },
    files: {},
    ...over,
  };
}

export type { Coverage };
