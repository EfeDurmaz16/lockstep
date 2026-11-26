/**
 * What a flow step was expected to show, against the answer it got. Two expectations exist: a
 * status an author wrote (`expect.status` of a scenario step), and "gone after delete" on the read
 * the planner puts behind a delete. Both are about the answer, so the blame is the answering
 * party's (the API, or the stand-in), never the subject that carried the request.
 *
 * Pure. One issue per failed expectation.
 */
import { isRefusal } from "./response.js";
import type { JudgeContext, RawIssue } from "./types.js";
import type { Exchange } from "../wirekit/exchange.js";

export type StepExpectation = { kind: "status"; status: number } | { kind: "gone-after-delete" } | { kind: string };

const GONE: ReadonlySet<number> = new Set([404, 410]);

export function judgeFlowStep(expect: readonly StepExpectation[], exchanges: readonly Exchange[], ctx: JudgeContext): RawIssue[] {
  const last = [...exchanges].reverse().find((exchange) => exchange.response !== undefined && !isRefusal(exchange));
  const status = last?.response?.status;
  if (last === undefined || status === undefined) return [];
  const out: RawIssue[] = [];
  const base = { stage: "flow" as const, side: "response" as const, operationKey: ctx.call.operationKey, at: { in: "status" as const }, exchange: last.seq, responseStatus: status };
  for (const one of expect) {
    if (one.kind === "status" && "status" in one && one.status !== status) {
      out.push({ ...base, code: "LS-FLOW-STATUS", kind: "flow-status", expected: `HTTP ${one.status}, as the scenario step expects`, observed: `HTTP ${status}` });
    } else if (one.kind === "gone-after-delete" && !GONE.has(status) && status < 500) {
      out.push({ ...base, code: "LS-FLOW-NOT-GONE", kind: "flow-not-gone", expected: "HTTP 404 or 410 for the record the flow deleted", observed: `HTTP ${status}` });
    }
  }
  return out;
}
