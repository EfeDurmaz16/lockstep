/**
 * The judge of one exchange (PLAN's signature): route, security, headers, query, body, status,
 * content type, response body, in that order, with the early stops of DESIGN 4.4.
 *
 * `judgeExchange` gives the issues and what each stage said, before blame; `judge` adds blame and
 * returns kernel findings with their evidence. Both are pure: judging the same exchange twice
 * gives deep-equal results with equal fingerprints.
 */
import type { Exchange } from "../wirekit/exchange.js";
import type { Finding } from "../findings/types.js";
import type { Contract } from "../contract/types.js";
import { attribute, evidenceFor, toFinding } from "./blame.js";
import { judgeRequest } from "./request.js";
import { isRefusal, judgeResponse } from "./response.js";
import type { ExchangeJudgement, JudgeContext, JudgeStage, StageState } from "./types.js";

export { CODES, codeInfo } from "./codes.js";
export { attribute, evidenceFor, toFinding } from "./blame.js";
export { attemptReport, idempotencyHeaderOf, judgeAttempts } from "./attempts.js";
export { judgeDecode } from "./decode.js";
export { judgeTsTypes } from "./types-ts.js";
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
