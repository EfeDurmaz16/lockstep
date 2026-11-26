import { describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { buildFlowGraph } from "../src/flows/graph.js";
import { planFlows } from "../src/flows/plan.js";
import { READ_ONLY_POLICY } from "../src/targets/policy.js";
import type { SafetyPolicy } from "../src/targets/types.js";
import { WIDE, countBy, keysOf, planFaults, refusedSteps, requestsOf } from "./fixtures/flow-plan/checks.js";
import { PINS, STRIPE, pinned } from "./support/pinned-specs.js";

/**
 * planFlows on the regrade specs. Under the read-only policy every step is put to `admit` again
 * by the checker and none may be refused or be a write; against the stand-in and under a sandbox
 * policy the plan must be well formed. Counts are printed with FLOW_PLAN_REPORT=1, not pinned:
 * they move with the dependency graph.
 *
 * The pins and the cache rule are those of test/support/pinned-specs.ts.
 */
const LIMIT_MS = 5_000;
const ALL = [...PINS, STRIPE];
const SANDBOX: SafetyPolicy = { ...READ_ONLY_POLICY, mode: "sandbox-writes", hostAllow: ["sandbox.example"], deletes: "own-resources" };
const READS = new Set(["GET", "HEAD"]);

describe("planFlows on the regrade specs", () => {
  it.each(ALL.map((pin) => [pin.name, pin] as const))("%s: read-only plans no write, and every plan is well formed", async (_name, pin) => {
    const contract = openContract(await pinned(pin));
    const graph = buildFlowGraph(contract);
    const keys = contract.keys();

    const started = performance.now();
    const readOnly = planFlows(contract, graph, READ_ONLY_POLICY, WIDE, 1);
    const ms = performance.now() - started;
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(planFaults(readOnly, contract)).toEqual([]);
    expect(refusedSteps(readOnly, contract, READ_ONLY_POLICY)).toEqual([]);
    const steps = readOnly.flows.flatMap((flow) => [...flow.steps, ...flow.teardown]);
    expect(steps.filter((step) => !READS.has(step.operationKey.split(" ")[0]!))).toEqual([]);
    expect(readOnly.flows.filter((flow) => flow.kind === "lifecycle" || flow.writes !== "none" || flow.teardown.length > 0)).toEqual([]);
    const reasons = new Map(readOnly.unplanned.map((entry) => [entry.operationKey, entry.reason]));
    for (const key of keys) if (!READS.has(key.split(" ")[0]!)) expect(reasons.get(key), key).toBe("write-blocked");
    // PayPal Orders has no list: its one read needs an id only a create returns, so its read-only plan is empty.
    if (graph.resources.some((resource) => resource.list && contract.operation(resource.list as never)?.safety === "safe" && !/\{/.test(resource.path))) expect(readOnly.flows.length).toBeGreaterThan(0);
    // Pure: the same input gives the same plan.
    expect(planFlows(contract, graph, READ_ONLY_POLICY, WIDE, 1)).toEqual(readOnly);

    // The policy's own budget as the plan budget: the plan stays inside it.
    const capped = planFlows(contract, graph, READ_ONLY_POLICY, { maxRequests: READ_ONLY_POLICY.budget.maxRequests, maxFlows: 10_000, pagesPerList: 2 }, 1);
    expect(planFaults(capped, contract)).toEqual([]);
    expect(capped.flows.reduce((count, flow) => count + requestsOf(flow), 0)).toBeLessThanOrEqual(READ_ONLY_POLICY.budget.maxRequests);

    const standIn = planFlows(contract, graph, "stand-in", WIDE, 1);
    expect(planFaults(standIn, contract)).toEqual([]);
    expect(standIn.unplanned.filter((entry) => entry.reason !== "needs-value")).toEqual([]);
    // Everything the read-only plan reaches, the stand-in plan reaches too.
    const all = keysOf(standIn);
    expect([...keysOf(readOnly)].filter((key) => !all.has(key))).toEqual([]);

    const sandbox = planFlows(contract, graph, SANDBOX, WIDE, 1);
    expect(planFaults(sandbox, contract)).toEqual([]);
    expect(refusedSteps(sandbox, contract, SANDBOX)).toEqual([]);

    if (process.env.FLOW_PLAN_REPORT) {
      const line = (name: string, plan: typeof readOnly): string =>
        `  ${name}: flows ${JSON.stringify(countBy(plan.flows, (flow) => flow.kind))}, ${plan.flows.reduce((count, flow) => count + requestsOf(flow), 0)} requests, operations planned ${keysOf(plan).size} of ${keys.length}, unplanned ${JSON.stringify(countBy(plan.unplanned, (entry) => entry.reason))}, teardowns ${plan.flows.filter((flow) => flow.teardown.length).length}`;
      console.log([`${pin.name}: ${keys.length} operations, ${graph.resources.length} resources, read-only plan in ${Math.round(ms)} ms`, line("read-only", readOnly), line("read-only, 500 requests", capped), line("stand-in", standIn), line("sandbox", sandbox)].join("\n"));
    }
  });
});
