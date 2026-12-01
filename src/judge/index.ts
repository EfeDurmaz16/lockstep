/**
 * The judge of one exchange (PLAN's signature): route, security, headers, query, body, status,
 * content type, response body, in that order, with the early stops of DESIGN 4.4.
 *
 * `judgeExchange` gives the issues and what each stage said, before blame; `judge` adds blame and
 * returns kernel findings with their evidence. Both are pure: judging the same exchange twice
 * gives deep-equal results with equal fingerprints.
 *
 * `judgeCall` is everything about one call window: `judgeExchange` on every exchange, then the
 * attempts judge over the window, then the decode judge on what the subject returned.
 */
import type { Exchange } from "../wirekit/exchange.js";
import type { Outcome } from "../wirekit/protocol.js";
import type { Evidence, Finding } from "../findings/types.js";
import { PLANTED_HEADER } from "../contract/marks.js";
import type { Contract, ContractOperation } from "../contract/types.js";
import type { EvidenceRecord } from "../targets/types.js";
import { attemptReport, judgeAttempts } from "./attempts.js";
import { attribute, evidenceFor, toFinding } from "./blame.js";
import { judgeDecode } from "./decode.js";
import { judgeRequest, short } from "./request.js";
import { isRefusal, judgeResponse } from "./response.js";
import type { ExchangeJudgement, JudgeContext, JudgedCall, JudgeStage, RawIssue, StageState } from "./types.js";

export { CODES, codeInfo } from "./codes.js";
export { attribute, evidenceFor, toFinding } from "./blame.js";
export { attemptReport, idempotencyHeaderOf, judgeAttempts } from "./attempts.js";
export { judgeDecode } from "./decode.js";
export { judgeTsTypes } from "./types-ts.js";
export { judgeFlowStep, type StepExpectation } from "./flow.js";
export { judgeRequest, type RequestJudgement, type RequestStage } from "./request.js";
export { isRefusal, judgeResponse, type ResponseJudgement, type ResponseStage } from "./response.js";
export type * from "./types.js";

function allStages(state: StageState): Record<JudgeStage, StageState> {
  return {
    route: state,
    security: state,
    headers: state,
    query: state,
    body: state,
    status: state,
    "content-type": state,
    "response-body": state,
    attempts: "not-applicable",
    decode: "not-applicable",
    flow: "not-applicable",
  };
}

/** The eight stages over one exchange, before blame. A proxy refusal (599 with x-lockstep-refused) is not judged. */
export function judgeExchange(exchange: Exchange, contract: Contract, ctx: JudgeContext): ExchangeJudgement {
  if (isRefusal(exchange)) return { judged: false, issues: [], stages: allStages("skipped") };
  const request = judgeRequest(exchange, contract, ctx);
  const stages = { ...allStages("skipped"), ...request.stages };
  if (!request.operation) return { judged: true, issues: request.issues, stages };
  const requestFailed = Object.values(request.stages).includes("fail");
  const response = judgeResponse(exchange, request.operation, ctx, requestFailed);
  return { judged: true, operationKey: request.operation.key, issues: [...request.issues, ...response.issues], stages: { ...stages, ...response.stages } };
}

/** PLAN's signature: the findings of one exchange, each with its blame and its wire proof. */
export function judge(exchange: Exchange, contract: Contract, ctx: JudgeContext): Finding[] {
  const context = ctx.contract === contract ? ctx : { ...ctx, contract };
  return judgeExchange(exchange, contract, context).issues.map((issue) => toFinding(issue, attribute(issue, context), context, evidenceFor(issue, [exchange], context)));
}

const SLOTS = { path: "path", query: "query", header: "headers", cookie: "cookies" } as const;

/**
 * Every value the call gives passes the schema the operation declares for it. A subject that
 * refuses an input the contract itself rejects (an id the target handed out that breaks the
 * parameter's type) is right to refuse, so nothing is raised for it.
 */
function inputAccepted(operation: ContractOperation, input: JudgeContext["call"]["input"]): boolean {
  for (const param of operation.params) {
    const group = input[SLOTS[param.decl.in]] as Record<string, unknown> | undefined;
    const value = group?.[param.decl.wire];
    if (value === undefined) {
      if (param.decl.required) return false;
      continue;
    }
    // A header or cookie value of the input is wire text: its schema is read after decoding, not here.
    if (param.decl.in === "header" || param.decl.in === "cookie") continue;
    if (param.schema.validate(value, "request").length > 0) return false;
  }
  if (input.body !== undefined && operation.body) {
    const media = operation.body.media.find((entry) => entry.mediaType === input.mediaType) ?? operation.body.media.find((entry) => entry.kind === "json") ?? operation.body.media[0];
    if (media?.schema && media.schema.validate(input.body, "request").length > 0) return false;
  } else if (input.body === undefined && operation.body?.required) return false;
  return true;
}

const RESPONSE_STAGES: ReadonlySet<JudgeStage> = new Set(["status", "content-type", "response-body"]);

/** fail beats pass, pass beats skipped, skipped beats not-applicable: one failing page fails the stage for the call. */
const RANK: Record<StageState, number> = { "not-applicable": 0, skipped: 1, pass: 2, fail: 3 };
const worse = (a: StageState, b: StageState): StageState => (RANK[b] > RANK[a] ? b : a);

/**
 * Everything about one call window: the eight stages on every exchange, then attempts, then decode.
 *
 * `records` are the records of ONE call (ProxySession.end). `outcome` is what the subject returned,
 * absent for the control sender, which returns nothing.
 *
 * A window with a 599 the proxy or a target wrote (a refusal, a network error, a replay miss) is
 * never proven and its attempts and returned value are not judged: the subject reacted to an
 * answer the API did not give. The exchanges that were answered are still judged.
 *
 * A docs call names a fence, not an operation: the operation the first request routes to is used.
 */
/** What a host says when the subject has no field or keyword for a declared input (src/wirekit/hosts/go.ts, python.ts). */
const UNBINDABLE = /has no field for \w+ parameter|parameter \S+ has no keyword in the binding/;

export function judgeCall(records: readonly EvidenceRecord[], outcome: Outcome | undefined, ctx: JudgeContext): JudgedCall {
  const ordered = [...records].sort((a, b) => a.exchange.seq - b.exchange.seq);
  const exchanges = ordered.map((record) => record.exchange);
  const contract = ctx.contract;
  let stages = allStages("not-applicable");
  const issues: RawIssue[] = [];
  let routed: string | undefined;
  let refused = false;

  for (const record of ordered) {
    const judgement = judgeExchange(record.exchange, contract, ctx);
    if (!judgement.judged) {
      refused = true;
      continue;
    }
    routed ??= judgement.operationKey;
    // A planted fault is the engine's own answer: only the request side of that exchange is judged.
    const planted = record.exchange.response?.headers.some(([name]) => name.toLowerCase() === PLANTED_HEADER) === true;
    issues.push(...(planted ? judgement.issues.filter((issue) => issue.side !== "response") : judgement.issues));
    for (const stage of Object.keys(stages) as JudgeStage[]) {
      if (planted && RESPONSE_STAGES.has(stage)) continue;
      stages = { ...stages, [stage]: worse(stages[stage], judgement.stages[stage]) };
    }
    // The proxy saw a credential placeholder where the contract names no credential (EvidenceRecord.unplaced).
    if (record.unplaced?.length && !judgement.issues.some((issue) => issue.code === "LS-REQ-AUTH-PLACEMENT")) {
      for (const place of record.unplaced) {
        const cut = place.indexOf(":");
        const where = cut < 0 ? place : place.slice(0, cut);
        const at: RawIssue["at"] = where === "header" || where === "query" || where === "cookie" ? { in: where, name: place.slice(cut + 1) } : { in: where === "path" ? "path" : "body" };
        issues.push({
          code: "LS-REQ-AUTH-PLACEMENT", kind: "auth-placement", stage: "security", side: "request", operationKey: judgement.operationKey ?? ctx.call.operationKey,
          at, exchange: record.exchange.seq, wireEqualsInput: false, detail: `the credential was sent in ${place}, where the spec declares none`,
        });
      }
      stages = { ...stages, security: "fail" };
    }
  }

  const key = contract.operation(ctx.call.operationKey as ContractOperation["key"]) ? ctx.call.operationKey : routed;
  const operation = key === undefined ? undefined : contract.operation(key as ContractOperation["key"]);
  const context: JudgeContext = operation && key !== ctx.call.operationKey ? { ...ctx, call: { ...ctx.call, operationKey: operation.key } } : ctx;
  const last = exchanges.at(-1);

  const brokenAnswer = stages["content-type"] === "fail" || stages["response-body"] === "fail";
  const wireOnly = ctx.subject.target === "docs";
  let attemptIssues: RawIssue[] = [];
  let decodeIssues: RawIssue[] = [];
  if (operation && last && !refused) {
    attemptIssues = judgeAttempts(attemptReport(ordered, operation), context);
    stages = { ...stages, attempts: attemptIssues.length ? "fail" : "pass" };
    if (wireOnly) {
      // A README example prints what its author chose to print, not the answer: only its wire is judged.
      stages = { ...stages, decode: "not-applicable" };
    } else if (outcome !== undefined && brokenAnswer) {
      // The subject was handed an answer that breaks the contract. Whatever it did with it (threw, dropped a
      // field it could not type) says nothing about the subject: the finding is the answer's own, raised above.
      stages = { ...stages, decode: "skipped" };
    } else if (outcome !== undefined) {
      decodeIssues = judgeDecode(outcome, last, context, exchanges);
      const unread = context.call.mode === "raw" || context.call.mode === "stream";
      stages = { ...stages, decode: decodeIssues.length ? "fail" : unread ? "not-applicable" : "pass" };
    }
  } else if (last) {
    stages = { ...stages, attempts: "skipped", ...(outcome !== undefined ? { decode: "skipped" as const } : {}) };
  }

  // Nothing on the wire and an error of the subject's own, for a call the contract accepts: the
  // subject cannot make this call. Not raised for a host that failed (isSdkError false), for a
  // call sent without a credential on purpose, or for a case that plants a fault in its input.
  let notSent: RawIssue | undefined;
  const plantedInput = ctx.case?.tags?.some((tag) => tag.startsWith("negative")) === true;
  const asked = contract.operation(ctx.call.operationKey as ContractOperation["key"]);
  if (ordered.length === 0 && outcome?.kind === "error" && outcome.error.isSdkError && ctx.subject.target !== "control" && ctx.subject.target !== "docs" && !ctx.withoutCredential && !plantedInput && asked && inputAccepted(asked, ctx.call.input)) {
    // A CLI that exits with its usage code, or an MCP server that answers "invalid params", states that
    // it does not take this input the way the host handed it over. That is shown and not gating: the
    // host builds the arguments, and a surface may leave an input out by design (a CLI with no file upload).
    const refusedInput = (ctx.subject.target === "cli" && outcome.error.className === "exit:2") || (ctx.subject.target === "mcp" && (outcome.error.code === "-32602" || outcome.error.code === "invalid_arguments"));
    notSent = {
      code: refusedInput ? "LS-REQ-INPUT-REFUSED" : "LS-REQ-NOT-SENT", kind: refusedInput ? "input-refused" : "not-sent", stage: "route", side: "request", operationKey: ctx.call.operationKey,
      at: { in: "route" }, wireEqualsInput: false,
      expected: "one request on the wire", observed: `${outcome.error.className}: ${short(outcome.error.message, 160)} (no request sent)`,
    };
    stages = { ...stages, route: "fail" };
  } else if (ordered.length === 0 && outcome?.kind === "error" && !outcome.error.isSdkError && outcome.error.className === "HostArgError" && UNBINDABLE.test(outcome.error.message) && ctx.subject.target !== "control" && ctx.subject.target !== "docs" && !plantedInput) {
    // The host could not hand the input over because the subject has no field or keyword for a declared
    // input (a Go params struct without the field). The subject cannot send it: shown, blamed on the
    // subject, not gating, like any input construct the kit lowers away.
    notSent = {
      code: "LS-KIT-CONSTRUCT-DROPPED", kind: "construct-dropped", stage: "route", side: "request", operationKey: ctx.call.operationKey,
      at: { in: "route" }, wireEqualsInput: false,
      expected: "an argument for every input the spec declares", observed: `${short(outcome.error.message, 200)} (no request sent)`,
    };
  }

  const returned: Evidence[] =
    outcome === undefined ? [] : [{ class: "executed-result", source: ctx.subject.findingSubject, excerpt: short(outcome.kind === "value" ? outcome.value : outcome.error, 240) }];
  const finding = (issue: RawIssue, extra: Evidence[] = []): Finding =>
    toFinding(issue, attribute(issue, context), context, [...evidenceFor(issue, exchanges, context), ...extra]);
  const findings = [...(notSent ? [finding(notSent, returned)] : []), ...issues.map((issue) => finding(issue)), ...attemptIssues.map((issue) => finding(issue)), ...decodeIssues.map((issue) => finding(issue, returned))];

  const failed = Object.values(stages).includes("fail");
  const status = last?.response?.status;
  const answered = !refused && status !== undefined;
  // The control returns nothing, so its call is proven by the wire alone; a subject's needs its returned value judged.
  const valueJudged = wireOnly ? true : outcome === undefined ? ctx.subject.target === "control" : outcome.kind === "value" && stages.decode !== "skipped";
  const proven = answered && !failed && status >= 200 && status < 300 && valueJudged;
  const errorPathOnly = answered && !failed && status >= 400 && stages.status === "pass" && (outcome === undefined || outcome.kind === "error");
  return { findings, stages, proven, errorPathOnly };
}
