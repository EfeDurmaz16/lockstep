// Checks every plan must pass, written apart from the planner. Test only.
import type { Contract } from "../../../src/contract/types.js";
import type { Flow, FlowPlan, FlowStep, PlanBudget } from "../../../src/flows/types.js";
import type { OperationKey } from "../../../src/match/key.js";
import { admit } from "../../../src/targets/policy.js";
import type { SafetyPolicy } from "../../../src/targets/types.js";

export const WIDE: PlanBudget = { maxRequests: 1_000_000, maxFlows: 1_000_000, pagesPerList: 2 };

export const requestsOf = (flow: Flow): number => [...flow.steps, ...flow.teardown].reduce((count, step) => count + (step.mode === "iterate" ? (step.pages ?? 1) : 1), 0);

export const keysOf = (plan: FlowPlan): Set<string> => new Set(plan.flows.flatMap((flow) => [...flow.steps, ...flow.teardown].map((step) => step.operationKey)));

/** Every way a plan can be malformed, whatever the policy. [] is a pass. */
export function planFaults(plan: FlowPlan, contract: Contract): string[] {
  const out: string[] = [];
  const keys = new Set<string>(contract.keys());
  const ids = new Set<string>();
  for (const flow of plan.flows) {
    if (ids.has(flow.id)) out.push(`flow id given twice: ${flow.id}`);
    ids.add(flow.id);
    if (!flow.steps.length) out.push(`${flow.id}: no steps`);
    if (flow.kind !== "authored" && flow.steps.length > 5) out.push(`${flow.id}: ${flow.steps.length} steps`);
    const check = (step: FlowStep, at: number, limit: number, where: string): void => {
      if (!keys.has(step.operationKey)) out.push(`${flow.id} ${where} ${at}: unknown operation ${step.operationKey}`);
      for (const [pointer, source] of Object.entries(step.bind)) {
        if (!/^\/(path|query|headers|cookies|body)(\/|$)/.test(pointer)) out.push(`${flow.id} ${where} ${at}: bind pointer ${pointer}`);
        if (source.step < 0 || source.step >= limit) out.push(`${flow.id} ${where} ${at}: ${pointer} reads step ${source.step}, which is not before it`);
      }
      if (step.mode === "iterate" && !(step.pages && step.pages >= 1)) out.push(`${flow.id} ${where} ${at}: an iterate step with no page count`);
    };
    flow.steps.forEach((step, at) => check(step, at, at, "step"));
    flow.teardown.forEach((step, at) => check(step, at, flow.steps.length, "teardown"));
  }
  const planned = keysOf(plan);
  const seen = new Set<string>();
  for (const entry of plan.unplanned) {
    if (!keys.has(entry.operationKey)) out.push(`unplanned names an unknown operation: ${entry.operationKey}`);
    if (planned.has(entry.operationKey)) out.push(`${entry.operationKey} is both planned and unplanned`);
    if (seen.has(entry.operationKey)) out.push(`${entry.operationKey} is unplanned twice`);
    if (!entry.detail) out.push(`${entry.operationKey} is unplanned with no detail`);
    seen.add(entry.operationKey);
  }
  for (const key of keys) if (!planned.has(key) && !seen.has(key)) out.push(`${key} is neither planned nor unplanned`);
  return out;
}

/**
 * Every step put to `admit` again, the way the proxy would ask: the operation's own method and its
 * path with a made-up value in each hole. A delete counts as addressing the run's own resource
 * only when an earlier step of the same flow is a create. Returns the steps that are refused.
 */
export function refusedSteps(plan: FlowPlan, contract: Contract, policy: SafetyPolicy): string[] {
  const out: string[] = [];
  for (const flow of plan.flows) {
    let created = false;
    for (const step of [...flow.steps, ...flow.teardown]) {
      const operation = contract.operation(step.operationKey as OperationKey);
      if (!operation) {
        out.push(`${flow.id}: ${step.operationKey} is not in the contract`);
        continue;
      }
      const path = operation.node.route.path.replace(/\{[^{}]+\}/g, "recheck");
      const admission = admit(policy, contract, { method: operation.node.route.method, path, host: policy.hostAllow[0] ?? "" }, { owns: () => created }, { sent: 0, startedMs: 0, lastSentMs: 0 }, 0);
      if (!admission.allow) out.push(`${flow.id}: ${step.operationKey} ${admission.reason}`);
      if (operation.node.kind.value === "create") created = true;
    }
  }
  return out;
}

export function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
  return out;
}
