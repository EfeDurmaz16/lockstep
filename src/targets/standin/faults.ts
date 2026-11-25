/**
 * A FaultPlan as wirekit script steps. A step wins over the stand-in's responder, so a planted
 * 429, 503, timeout or reset is what the subject gets, `times` times, and after that the request
 * falls through to the stand-in's own answer. The plan is served in the order it is written.
 *
 * `times` counts requests the step matched since the script was loaded (the proxy loads a script
 * per call with `begin(callId, script)`), so a plan loaded for one call plants its faults in that
 * call only.
 */
import type { FaultPlan } from "../../cases/types.js";
import { PLANTED_HEADER } from "../../contract/marks.js";
import type { BodySpec, Script, Step, StepMatch } from "../../wirekit/script.js";

/** The status a hang or reset step names in `respond`; never sent while the fault applies. */
const UNUSED_STATUS = 504;

export interface FaultStepOptions {
  /** Which requests the faults apply to. Default: every request. */
  match?: StepMatch;
  /** The body of a planted status, for an operation whose error shape is known. Default: empty. */
  bodyFor?: (status: number) => BodySpec | undefined;
}

export function faultSteps(plan: FaultPlan, options: FaultStepOptions = {}): Step[] {
  const match = options.match ?? {};
  const steps: Step[] = [];
  plan.forEach((fault, index) => {
    if (!Number.isInteger(fault.times) || fault.times < 1) return;
    const id = `fault:${index}:${fault.kind === "status" ? fault.status : fault.kind}`;
    const every = Array.from({ length: fault.times }, (_unused, attempt) => attempt);
    if (fault.kind === "status") {
      const body = options.bodyFor?.(fault.status);
      steps.push({
        id,
        match,
        respond: [{ status: fault.status, headers: { [PLANTED_HEADER]: "1", ...(fault.retryAfterS !== undefined ? { "retry-after": String(fault.retryAfterS) } : {}) }, ...(body ? { body } : {}) }],
        times: fault.times,
      });
    } else if (fault.kind === "timeout") {
      steps.push({ id, match, respond: [{ status: UNUSED_STATUS }], fault: { kind: "hang", ms: fault.ms }, faultOn: every, times: fault.times });
    } else {
      steps.push({ id, match, respond: [{ status: UNUSED_STATUS }], fault: { kind: "reset" }, faultOn: every, times: fault.times });
    }
  });
  return steps;
}

/** The plan as a script for one call. With no step left, the request goes to the responder (the stand-in). */
export function faultScript(plan: FaultPlan, options: FaultStepOptions = {}): Script {
  return { name: "stand-in faults", steps: faultSteps(plan, options) };
}
