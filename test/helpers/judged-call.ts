// One subject call judged the way a check run judges it, for tests that ask about a single call:
// the subject makes the call on its own session (a real recording server answering a wirekit
// Script, see test/support/session-double.ts), and judgeCall reads the records that session
// returned. Nothing is mocked: the request crosses a real socket and the judge is the product's.
import { deriveCasesFor } from "../../src/cases/derive.js";
import { expectedRequest } from "../../src/cases/serialize.js";
import type { WireCase } from "../../src/cases/types.js";
import type { Contract } from "../../src/contract/types.js";
import { judgeCall } from "../../src/judge/index.js";
import type { JudgeContext, JudgedCall } from "../../src/judge/types.js";
import type { OperationKey } from "../../src/match/key.js";
import type { Subject, SubjectCall, SubjectResult } from "../../src/subjects/types.js";
import type { Script } from "../../src/wirekit/script.js";

export type Ran = Extract<SubjectResult, { kind: "ran" }>;

/** The result of a call that ran; throws with the reason when the subject could not make it. */
export function ran(result: SubjectResult): Ran {
  if (result.kind !== "ran") throw new Error(`not provable: ${result.reason} ${result.detail}`);
  return result;
}

/** The first single-request case the engine derives for `operationKey` (seed 1), preferring `source`. */
export function caseOf(contract: Contract, operationKey: string, source?: string): WireCase {
  const cases = deriveCasesFor(contract, operationKey, { seed: 1 }).cases.filter((one) => one.mode === "call");
  const found = cases.find((one) => source === undefined || one.source === source) ?? cases[0];
  if (!found) throw new Error(`no single-request case for ${operationKey}`);
  return found;
}

/** The call a check run makes for a case: its input, answered by its own script unless `script` is given. */
export function callOf(wireCase: WireCase, extra: Partial<SubjectCall> & { script?: Script } = {}): SubjectCall {
  return { callId: wireCase.id, operationKey: wireCase.operationKey, input: wireCase.input, mode: "call", script: wireCase.respond, ...extra };
}

/**
 * The case a hand-written call stands for: the request the contract describes for its input
 * (expectedRequest, as a derived case holds it), so the judge compares what was sent with what the
 * call was given, not only with the schema. The rest is taken from a derived case of the operation.
 */
export function caseForCall(contract: Contract, call: SubjectCall): WireCase {
  const operation = contract.operation(call.operationKey as OperationKey);
  if (!operation) throw new Error(`the contract has no ${call.operationKey}`);
  const template = deriveCasesFor(contract, call.operationKey, { seed: 1 }).cases[0];
  if (!template) throw new Error(`no case is derived for ${call.operationKey}`);
  return {
    ...template,
    id: `${call.operationKey}#test:${call.callId}`,
    tags: [],
    mode: call.mode,
    input: call.input,
    built: { invented: [], fromExample: [], fromPool: [] },
    expect: { request: expectedRequest(operation, call.input, contract.basePaths[0] ?? ""), decoded: { kind: "wire-projection" } },
    respond: call.script ?? template.respond,
  };
}

export function judgeContext(contract: Contract, subject: Subject, call: SubjectCall, wireCase?: WireCase, tool: JudgeContext["tool"] = "check"): JudgeContext {
  return {
    contract, tool, subject: subject.spec,
    ...(wireCase ? { case: wireCase } : {}),
    built: wireCase?.built ?? { invented: [], fromExample: [], fromPool: [] },
    call: { callId: call.callId, operationKey: call.operationKey, input: call.input, mode: call.mode },
    target: { kind: "stand-in", deterministic: true, responseBlame: "standin" },
    redact: (text) => text,
  };
}

export interface Judged {
  result: Ran;
  judged: JudgedCall;
  /** `code findingSubject blame` of every finding, in the judge's order: what a test prints when it fails. */
  findings: string[];
}

/** Invokes `call` on `subject` and judges what it sent and returned, against `wireCase` or the case the call stands for. */
export async function judgedInvoke(contract: Contract, subject: Subject, call: SubjectCall, wireCase: WireCase = caseForCall(contract, call), tool: JudgeContext["tool"] = "check"): Promise<Judged> {
  const result = ran(await subject.invoke(call));
  const judged = judgeCall(result.records, result.outcome, judgeContext(contract, subject, call, wireCase, tool));
  return { result, judged, findings: judged.findings.map((finding) => `${finding.code} ${finding.subject} ${finding.blame}`) };
}
