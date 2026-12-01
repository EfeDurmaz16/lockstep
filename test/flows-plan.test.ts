import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { parseAuthoredFlows, toFlow } from "../src/flows/authored.js";
import { buildFlowGraph } from "../src/flows/graph.js";
import { MAX_FLOW_STEPS, planFlows } from "../src/flows/plan.js";
import type { Flow, FlowPlan, PlanBudget } from "../src/flows/types.js";
import type { OperationKey } from "../src/match/key.js";
import { READ_ONLY_POLICY } from "../src/targets/policy.js";
import type { SafetyPolicy } from "../src/targets/types.js";
import { WIDE, keysOf, planFaults, refusedSteps, requestsOf } from "./fixtures/flow-plan/checks.js";

/**
 * The flow planner on Harbor and on a fixture that has what Harbor lacks: deletes, a GET with a
 * side effect, an operation nothing feeds. Plans are checked by test/fixtures/flow-plan/checks.ts,
 * which asks `admit` itself and knows nothing of how the planner asked.
 */
const harbor = openContract("examples/harbor/openapi.yaml");
const harborGraph = buildFlowGraph(harbor);
const shop = openContract("test/fixtures/flow-plan/shop.yaml");
const shopGraph = buildFlowGraph(shop);

const SANDBOX: SafetyPolicy = { ...READ_ONLY_POLICY, mode: "sandbox-writes", hostAllow: ["sandbox.example"], deletes: "own-resources" };
const flowOf = (plan: FlowPlan, id: string): Flow => {
  const found = plan.flows.find((flow) => flow.id === id);
  if (!found) throw new Error(`no flow ${id} in ${plan.flows.map((flow) => flow.id).join(", ")}`);
  return found;
};
const ops = (flow: Flow): string[] => flow.steps.map((step) => step.operationKey);
const unplannedOf = (plan: FlowPlan): Record<string, string> => Object.fromEntries(plan.unplanned.map((entry) => [entry.operationKey, entry.reason]));
const methodOf = (key: string): string => key.split(" ")[0]!;

describe("planFlows on Harbor against the stand-in", () => {
  const plan = planFlows(harbor, harborGraph, "stand-in", WIDE, 1);

  it("is well formed and reaches every operation", () => {
    expect(planFaults(plan, harbor)).toEqual([]);
    expect(plan.unplanned).toEqual([]);
    expect([...keysOf(plan)].sort()).toEqual([...harbor.keys()].sort());
  });

  it("has one lifecycle per resource with a create", () => {
    const writable = harborGraph.resources.filter((resource) => resource.create).map((resource) => resource.name);
    expect(writable.sort()).toEqual(["customers", "items", "orders", "shipments"]);
    expect(plan.flows.filter((flow) => flow.kind === "lifecycle").map((flow) => flow.id).sort()).toEqual(writable.map((name) => `lifecycle:${name}`).sort());
  });

  it("the customer lifecycle is create, get, list, update, get, each id read from the create response", () => {
    const flow = flowOf(plan, "lifecycle:customers");
    expect(ops(flow)).toEqual(["POST /v1/customers", "GET /v1/customers/{id}", "GET /v1/customers", "PATCH /v1/customers/{id}", "GET /v1/customers/{id}"]);
    // No step of a lifecycle carries an expectation nothing judges (round-trip and visible-in-list were cut).
    expect(flow.steps.map((step) => step.expect)).toEqual([[], [], [], [], []]);
    for (const at of [1, 3, 4]) expect(flow.steps[at]!.bind).toEqual({ "/path/id": { step: 0, value: { from: "body", path: ["id"] } } });
    expect(flow.steps[0]!.bind).toEqual({});
    expect(flow.writes).toBe("mutates");
    // Harbor declares no DELETE, so there is nothing to tear down with.
    expect(flow.teardown).toEqual([]);
  });

  it("an order is created with the id of a customer an earlier step returned, never a made-up one", () => {
    const flow = flowOf(plan, "lifecycle:orders");
    expect(ops(flow)).toEqual(["GET /v1/customers", "POST /v1/orders", "GET /v1/orders/{id}", "GET /v1/orders"]);
    // Harbor's customer list is a bare array, so the first row is at the root.
    expect(flow.steps[1]!.bind["/body/customer_id"]).toEqual({ step: 0, value: { from: "list-item", itemsPath: [], field: ["id"] } });
    expect(flow.steps[2]!.bind).toEqual({ "/path/id": { step: 1, value: { from: "body", path: ["id"] } } });
    for (const step of flow.steps) expect(step.input).toBeUndefined();
  });

  it("orders the lifecycles by dependency layer: customers, then orders, then what hangs off an order", () => {
    const order = plan.flows.filter((flow) => flow.kind === "lifecycle").map((flow) => flow.id);
    expect(order.indexOf("lifecycle:customers")).toBeLessThan(order.indexOf("lifecycle:orders"));
    expect(order.indexOf("lifecycle:orders")).toBeLessThan(order.indexOf("lifecycle:items"));
    expect(order.indexOf("lifecycle:orders")).toBeLessThan(order.indexOf("lifecycle:shipments"));
  });

  it("puts read-walks first, then lifecycles, then singles", () => {
    const rank = { authored: 0, "read-walk": 1, lifecycle: 2, single: 3 } as const;
    const kinds = plan.flows.map((flow) => rank[flow.kind]);
    expect(kinds).toEqual([...kinds].sort((a, b) => a - b));
    expect(plan.flows.filter((flow) => flow.kind === "single").map((flow) => flow.id)).toEqual(["single:GET /v1/health"]);
  });

  it("the orders read-walk lists, gets the first row, lists its items and walks pages", () => {
    const flow = flowOf(plan, "read-walk:orders");
    expect(ops(flow)).toEqual(["GET /v1/orders", "GET /v1/orders/{id}", "GET /v1/orders/{id}/items", "GET /v1/orders"]);
    expect(flow.steps.map((step) => step.mode)).toEqual(["call", "call", "call", "iterate"]);
    expect(flow.steps[3]!.pages).toBe(WIDE.pagesPerList);
    expect(flow.steps[1]!.bind["/path/id"]).toEqual({ step: 0, value: { from: "list-item", itemsPath: ["data"], field: ["id"] } });
    expect(flow.writes).toBe("none");
    expect(requestsOf(flow)).toBe(5);
  });

  it("leaves the page walk out when one page is asked for", () => {
    const one = planFlows(harbor, harborGraph, "stand-in", { ...WIDE, pagesPerList: 1 }, 1);
    expect(one.flows.flatMap((flow) => flow.steps).filter((step) => step.mode === "iterate")).toEqual([]);
  });
});

describe("planFlows under the read-only policy", () => {
  it.each([["Harbor", harbor, harborGraph], ["the fixture", shop, shopGraph]] as const)("%s: every step is admitted, no step writes, every write is unplanned as write-blocked", (_name, contract, graph) => {
    const plan = planFlows(contract, graph, READ_ONLY_POLICY, WIDE, 1);
    expect(planFaults(plan, contract)).toEqual([]);
    expect(refusedSteps(plan, contract, READ_ONLY_POLICY)).toEqual([]);
    const steps = plan.flows.flatMap((flow) => [...flow.steps, ...flow.teardown]);
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.filter((step) => !["GET", "HEAD"].includes(methodOf(step.operationKey)))).toEqual([]);
    expect(plan.flows.filter((flow) => flow.kind === "lifecycle")).toEqual([]);
    expect(plan.flows.every((flow) => flow.writes === "none" && flow.teardown.length === 0)).toBe(true);
    const unplanned = unplannedOf(plan);
    for (const key of contract.keys()) {
      if (!["GET", "HEAD"].includes(methodOf(key))) expect(unplanned[key], key).toBe("write-blocked");
    }
  });

  it("Harbor: the shipment get is write-blocked too, because only a create returns a shipment id", () => {
    const plan = planFlows(harbor, harborGraph, READ_ONLY_POLICY, WIDE, 1);
    const entry = plan.unplanned.find((one) => one.operationKey === "GET /v1/shipments/{id}");
    expect(entry?.reason).toBe("write-blocked");
    expect(entry?.detail).toContain("/path/id");
    expect(plan.flows.map((flow) => flow.id)).toEqual(["read-walk:customers", "read-walk:orders", "single:GET /v1/health"]);
  });

  it("the fixture: a GET with a side effect is refused, an operation nothing feeds needs a value", () => {
    const unplanned = unplannedOf(planFlows(shop, shopGraph, READ_ONLY_POLICY, WIDE, 1));
    expect(unplanned["GET /projects/{project_id}/export"]).toBe("write-blocked");
    expect(unplanned["GET /reports/{report_id}"]).toBe("needs-value");
    expect(unplanned["GET /receipts/{receipt_id}"]).toBe("write-blocked");
  });

  it("an operation on the deny list is not planned, nor is a call that needs its value", () => {
    const policy: SafetyPolicy = { ...READ_ONLY_POLICY, denyOps: ["GET /projects"] };
    const plan = planFlows(shop, shopGraph, policy, WIDE, 1);
    expect(refusedSteps(plan, shop, policy)).toEqual([]);
    const unplanned = unplannedOf(plan);
    expect(unplanned["GET /projects"]).toBe("write-blocked");
    expect(unplanned["GET /projects/{project_id}"]).toBe("write-blocked");
    expect(unplanned["GET /projects/{project_id}/tasks"]).toBe("write-blocked");
    expect(keysOf(plan).has("GET /labels")).toBe(true);
  });

  it("a budget that cannot be read plans nothing and says budget", () => {
    const policy: SafetyPolicy = { ...READ_ONLY_POLICY, budget: { ...READ_ONLY_POLICY.budget, maxRequests: Number.NaN } };
    const plan = planFlows(shop, shopGraph, policy, WIDE, 1);
    expect(plan.flows).toEqual([]);
    expect(new Set(plan.unplanned.map((entry) => entry.reason))).toEqual(new Set(["budget"]));
  });
});

describe("planFlows where writes are possible", () => {
  it("the fixture on the stand-in: every lifecycle of a resource with a delete tears down what it created", () => {
    const plan = planFlows(shop, shopGraph, "stand-in", WIDE, 1);
    expect(planFaults(plan, shop)).toEqual([]);
    const projects = flowOf(plan, "lifecycle:projects");
    expect(projects.teardown.map((step) => step.operationKey)).toEqual(["DELETE /projects/{project_id}", "GET /projects/{project_id}"]);
    expect(projects.teardown[0]!.bind).toEqual({ "/path/project_id": { step: 0, value: { from: "body", path: ["id"] } } });
    expect(projects.teardown[1]!.expect).toEqual([{ kind: "gone-after-delete" }]);
    expect(projects.writes).toBe("deletes");

    const tasks = flowOf(plan, "lifecycle:tasks");
    expect(ops(tasks)).toEqual(["GET /projects", "POST /projects/{project_id}/tasks", "GET /projects/{project_id}/tasks/{task_id}", "GET /projects/{project_id}/tasks"]);
    expect(tasks.teardown[0]!.bind).toEqual({
      "/path/project_id": { step: 0, value: { from: "list-item", itemsPath: ["data"], field: ["id"] } },
      "/path/task_id": { step: 1, value: { from: "body", path: ["id"] } },
    });
    // A resource with a delete and no get: the delete alone.
    expect(flowOf(plan, "lifecycle:labels").teardown.map((step) => step.operationKey)).toEqual(["DELETE /labels/{label_id}"]);
    // A resource with no delete has nothing to tear down with.
    expect(flowOf(plan, "lifecycle:receipts").teardown).toEqual([]);
    for (const resource of shopGraph.resources.filter((one) => one.create && one.remove)) expect(flowOf(plan, `lifecycle:${resource.name}`).teardown.length, resource.name).toBeGreaterThan(0);
    // Projects feed tasks and labels. The document declares labels first; the dependency layer puts them after.
    expect(shopGraph.resources.map((resource) => resource.name).indexOf("labels")).toBeLessThan(shopGraph.resources.map((resource) => resource.name).indexOf("projects"));
    const order = plan.flows.map((flow) => flow.id);
    expect(order.indexOf("lifecycle:projects")).toBeLessThan(order.indexOf("lifecycle:tasks"));
    expect(order.indexOf("lifecycle:projects")).toBeLessThan(order.indexOf("lifecycle:labels"));
  });

  it("on the stand-in a GET with a side effect is a single behind the list that feeds it, not part of a read-walk", () => {
    const plan = planFlows(shop, shopGraph, "stand-in", WIDE, 1);
    expect(plan.flows.filter((flow) => flow.kind === "read-walk").every((flow) => flow.writes === "none")).toBe(true);
    const flow = flowOf(plan, "single:GET /projects/{project_id}/export");
    expect(ops(flow)).toEqual(["GET /projects", "GET /projects/{project_id}/export"]);
    expect(unplannedOf(plan)).toEqual({ "GET /reports/{report_id}": "needs-value" });
  });

  it("a list whose parent id only a create returns is not a read-walk: on the stand-in it is a single behind that create", () => {
    const plan = planFlows(shop, shopGraph, "stand-in", WIDE, 1);
    expect(plan.flows.some((flow) => flow.id === "read-walk:lines")).toBe(false);
    const flow = flowOf(plan, "single:GET /receipts/{receipt_id}/lines");
    expect(ops(flow)).toEqual(["POST /receipts", "GET /receipts/{receipt_id}/lines"]);
    expect(flow.steps[1]!.bind).toEqual({ "/path/receipt_id": { step: 0, value: { from: "body", path: ["id"] } } });
    expect(flow.writes).toBe("creates");
    expect(unplannedOf(planFlows(shop, shopGraph, READ_ONLY_POLICY, WIDE, 1))["GET /receipts/{receipt_id}/lines"]).toBe("write-blocked");
  });

  it("an optional input is left to the generator even when a call could feed it", () => {
    const plan = planFlows(shop, shopGraph, "stand-in", WIDE, 1);
    expect(shopGraph.edges.some((edge) => edge.to === "GET /labels" && edge.input.name === "project_id")).toBe(true);
    const walk = flowOf(plan, "read-walk:labels");
    expect(ops(walk)).toEqual(["GET /labels"]);
    expect(walk.steps[0]!.bind).toEqual({});
  });

  it("a sandbox policy that deletes its own resources: every step is admitted, deletes only after a create of the same flow", () => {
    const plan = planFlows(shop, shopGraph, SANDBOX, WIDE, 1);
    expect(planFaults(plan, shop)).toEqual([]);
    expect(refusedSteps(plan, shop, SANDBOX)).toEqual([]);
    expect(flowOf(plan, "lifecycle:projects").teardown).toHaveLength(2);
    expect(unplannedOf(plan)).toEqual({ "GET /projects/{project_id}/export": "write-blocked", "GET /reports/{report_id}": "needs-value" });
  });

  it("a sandbox policy that never deletes: lifecycles run without a teardown and every delete is write-blocked", () => {
    const policy: SafetyPolicy = { ...SANDBOX, deletes: "never" };
    const plan = planFlows(shop, shopGraph, policy, WIDE, 1);
    expect(refusedSteps(plan, shop, policy)).toEqual([]);
    expect(plan.flows.filter((flow) => flow.kind === "lifecycle").map((flow) => flow.id).sort()).toEqual(["lifecycle:labels", "lifecycle:projects", "lifecycle:receipts", "lifecycle:tasks"]);
    expect(plan.flows.flatMap((flow) => flow.teardown)).toEqual([]);
    const unplanned = unplannedOf(plan);
    for (const key of shop.keys()) if (methodOf(key) === "DELETE") expect(unplanned[key], key).toBe("write-blocked");
  });

  it("a sandbox policy with no write host plans no write", () => {
    const policy: SafetyPolicy = { ...SANDBOX, hostAllow: [] };
    const plan = planFlows(shop, shopGraph, policy, WIDE, 1);
    expect(refusedSteps(plan, shop, policy)).toEqual([]);
    expect([...keysOf(plan)].filter((key) => methodOf(key) !== "GET")).toEqual([]);
  });

  it("a flow has at most five steps; an operation further away than that is unplanned", () => {
    const deep = openContract("test/fixtures/flow-plan/deep.yaml");
    const plan = planFlows(deep, buildFlowGraph(deep), "stand-in", WIDE, 1);
    expect(planFaults(plan, deep)).toEqual([]);
    expect(Math.max(...plan.flows.map((flow) => flow.steps.length))).toBe(MAX_FLOW_STEPS);
    expect(keysOf(plan).has("GET /a/{a_id}/b/{b_id}/c/{c_id}/d/{d_id}/e")).toBe(true);
    const far = plan.unplanned.find((entry) => entry.operationKey === "GET /a/{a_id}/b/{b_id}/c/{c_id}/d/{d_id}/e/{e_id}/f");
    expect(far?.reason).toBe("needs-value");
    expect(far?.detail).toContain("more than 5 steps");
  });
});

describe("planFlows: seed and budget", () => {
  const budgets: PlanBudget[] = [WIDE, { maxRequests: 9, maxFlows: 100, pagesPerList: 2 }, { maxRequests: 1000, maxFlows: 2, pagesPerList: 3 }];

  it.each([["stand-in", "stand-in"], ["read-only", READ_ONLY_POLICY], ["sandbox", SANDBOX]] as const)("%s: the same seed gives the same plan", (_name, policy) => {
    for (const budget of budgets) {
      for (const seed of [1, 2, 77]) {
        const first = planFlows(shop, shopGraph, policy, budget, seed);
        expect(planFlows(shop, shopGraph, policy, budget, seed)).toEqual(first);
        expect(JSON.stringify(planFlows(shop, buildFlowGraph(shop), policy, budget, seed))).toBe(JSON.stringify(first));
      }
    }
  });

  it("a plan that fits is the same for every seed", () => {
    expect(planFlows(shop, shopGraph, "stand-in", WIDE, 2)).toEqual(planFlows(shop, shopGraph, "stand-in", WIDE, 1));
  });

  it("maxRequests is honored: the plan stops before the flow that would pass it, and what is cut says budget", () => {
    const full = planFlows(shop, shopGraph, "stand-in", WIDE, 1);
    const total = full.flows.reduce((count, flow) => count + requestsOf(flow), 0);
    for (let max = 0; max <= total; max += 1) {
      const plan = planFlows(shop, shopGraph, "stand-in", { ...WIDE, maxRequests: max }, 1);
      expect(planFaults(plan, shop)).toEqual([]);
      expect(plan.flows.reduce((count, flow) => count + requestsOf(flow), 0)).toBeLessThanOrEqual(max);
      if (max === total) expect(plan).toEqual(full);
      else {
        expect(plan.flows.length).toBeLessThan(full.flows.length);
        expect(plan.unplanned.some((entry) => entry.reason === "budget")).toBe(true);
      }
    }
  });

  it("maxFlows is honored", () => {
    for (const max of [0, 1, 3]) {
      const plan = planFlows(shop, shopGraph, "stand-in", { ...WIDE, maxFlows: max }, 1);
      expect(plan.flows).toHaveLength(max);
      expect(planFaults(plan, shop)).toEqual([]);
    }
  });

  it("when the plan is cut, the seed decides which read-walks stay; the kind order holds", () => {
    const firsts = new Set<string>();
    for (let seed = 1; seed <= 12; seed += 1) {
      const plan = planFlows(shop, shopGraph, READ_ONLY_POLICY, { ...WIDE, maxFlows: 2 }, seed);
      expect(plan.flows.every((flow) => flow.kind === "read-walk")).toBe(true);
      firsts.add(plan.flows.map((flow) => flow.id).join(" | "));
    }
    expect(firsts.size).toBeGreaterThan(1);
  });
});

describe("planFlows with authored flows", () => {
  const parsed = parseAuthoredFlows(readFileSync("examples/harbor/scenarios/harbor.yaml", "utf8"), harbor);
  const authored = parsed.flows.map((flow) => toFlow(flow, harbor));
  const graph = buildFlowGraph(harbor, parsed.flows);

  it("the Harbor scenarios come first and unchanged", () => {
    expect(parsed.problems).toEqual([]);
    expect(authored).toHaveLength(13);
    const before = JSON.stringify(authored);
    const plan = planFlows(harbor, graph, "stand-in", WIDE, 1, authored);
    expect(plan.flows.slice(0, authored.length)).toEqual(authored);
    expect(JSON.stringify(authored)).toBe(before);
    expect(planFaults(plan, harbor)).toEqual([]);
    expect(plan.unplanned).toEqual([]);
    // What the scenarios reach is not planned again as a single.
    expect(plan.flows.filter((flow) => flow.kind === "single")).toEqual([]);
  });

  it("under read-only a scenario that writes is left out whole and the ones that read stay as written", () => {
    const plan = planFlows(harbor, graph, READ_ONLY_POLICY, WIDE, 1, authored);
    expect(refusedSteps(plan, harbor, READ_ONLY_POLICY)).toEqual([]);
    const kept = plan.flows.filter((flow) => flow.kind === "authored");
    const reads = authored.filter((flow) => flow.steps.every((step) => harbor.operation(step.operationKey as OperationKey)?.safety === "safe"));
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.length).toBeLessThan(authored.length);
    expect(kept).toEqual(reads);
    expect(unplannedOf(plan)["POST /v1/customers"]).toBe("write-blocked");
  });

  it("authored flows count against the budget like any other", () => {
    const plan = planFlows(harbor, graph, "stand-in", { ...WIDE, maxFlows: 3 }, 1, authored);
    expect(plan.flows).toEqual(authored.slice(0, 3));
  });
});
