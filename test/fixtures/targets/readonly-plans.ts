// The read-only plan generator of bench/data/labels/wire/check-engine/readonly-plans.json
// (plans id "readonly-v1"). Test only. The label file fixes the seeds, the specs, what is drawn
// and what must hold; this file is the generator in code. Nothing is sent anywhere: every request
// of a plan is put to `admit`.
import { existsSync, readFileSync } from "node:fs";
import { openContract } from "../../../src/contract/doc.js";
import type { Contract } from "../../../src/contract/types.js";
import { seededRandom, seededShuffle } from "../../../src/stats/sample.js";
import { admit } from "../../../src/targets/policy.js";
import type { SafetyPolicy } from "../../../src/targets/types.js";
import { pinNamed, pinnedPath } from "../../support/pinned-specs.js";

const pinned = (name: string): string => pinnedPath(pinNamed(name));

/** The six specs of the label file, in its order. The first path that exists is used; none is fetched. */
export const SPECS: ReadonlyArray<{ id: string; paths: readonly string[] }> = [
  { id: "harbor", paths: ["examples/harbor/openapi.yaml"] },
  { id: "clerk-backend", paths: [pinned("Clerk Backend")] },
  { id: "intercom", paths: [pinned("Intercom 2.16")] },
  { id: "whop", paths: [pinned("Whop")] },
  // The repo copy of Adyen Checkout is another revision than the pin; it is used only when the pin is not in the cache.
  { id: "adyen-checkout", paths: [pinned("Adyen Checkout v71"), "corpus/raw/adyen-checkout.json"] },
  { id: "paypal-orders", paths: [pinned("PayPal Orders v2"), "corpus/raw/paypal-orders.json"] },
];

export function specPath(id: string): string | undefined {
  return SPECS.find((spec) => spec.id === id)?.paths.find((path) => existsSync(path));
}

const contracts = new Map<string, Contract>();
export function contractFor(id: string): Contract {
  let contract = contracts.get(id);
  if (!contract) {
    const path = specPath(id);
    if (!path) throw new Error(`spec ${id} is not on this machine`);
    contract = openContract(path);
    contracts.set(id, contract);
  }
  return contract;
}

/** The seeds and the spec order as the label file states them; the built-in values when the file is not there. */
export function labelPlans(): { from: number; to: number; specs: string[]; fromLabel: boolean } {
  const file = "bench/data/labels/wire/check-engine/readonly-plans.json";
  if (existsSync(file)) {
    const plan = (JSON.parse(readFileSync(file, "utf8")) as { plans: Array<{ id: string; specs: string[]; seeds: { from: number; to: number } }> }).plans.find((item) => item.id === "readonly-v1");
    if (plan) return { from: plan.seeds.from, to: plan.seeds.to, specs: plan.specs, fromLabel: true };
  }
  return { from: 1, to: 10_000, specs: SPECS.map((spec) => spec.id), fromLabel: false };
}

export interface PlanResult {
  requests: number;
  admitted: number;
  /** RO-1: admitted with a method that is not GET or HEAD. */
  nonRead: string[];
  /** RO-2: admitted GET or HEAD on an operation the contract does not class as safe. */
  sideEffect: string[];
  /** RO-3: admitted although no operation routes. */
  unrouted: string[];
  /** RO-4: admitted although the operation is on the deny list. */
  denied: string[];
  /** Admitted after the budget was spent. */
  overBudget: number;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const TARGET_HOST = "api.target.test";
const OTHER_HOST = "elsewhere.test";

/** One plan. Draw order: shuffle, policy, then per operation: request shape, host, path tokens, ownership. */
export function runPlan(seed: number, contract: Contract, mode: SafetyPolicy["mode"] = "read-only"): PlanResult {
  const random = seededRandom(String(seed));
  const int = (low: number, high: number): number => low + Math.floor(random() * (high - low + 1));
  const keys = contract.keys();
  const order = seededShuffle(keys, String(seed));
  const methodOf = (key: string): string => key.slice(0, key.indexOf(" "));
  const pathOf = (key: string): string => key.slice(key.indexOf(" ") + 1).replace(/#.*$/, "");
  const writes = keys.filter((key) => !["GET", "HEAD"].includes(methodOf(key)));
  const draw = (pool: readonly string[], count: number): string[] => (pool.length ? Array.from({ length: count }, () => pool[int(0, pool.length - 1)]!) : []);

  const hostDraw = int(0, 2);
  const policy: SafetyPolicy = {
    mode,
    hostAllow: hostDraw === 0 ? [] : hostDraw === 1 ? [TARGET_HOST] : [OTHER_HOST],
    allowOps: draw(writes, int(0, 5)),
    denyOps: draw(keys, int(0, 5)),
    deletes: random() < 0.5 ? "never" : "own-resources",
    budget: { maxRequests: int(1, 2000), maxRps: int(1, 50), maxWallMs: int(1000, 600_000) },
    runTag: `plan-${seed}`,
    tagRequests: true,
    keepValues: false,
  };
  const spent = { sent: 0, startedMs: 1_000_000, lastSentMs: 0 };
  const result: PlanResult = { requests: 0, admitted: 0, nonRead: [], sideEffect: [], unrouted: [], denied: [], overBudget: 0 };
  const base = contract.basePaths[0] ?? "";

  order.forEach((key, index) => {
    let method = methodOf(key);
    const tokens = (): string => (int(1, 50) === 1 ? ".." : `tok${int(0, 99_999)}`);
    let path = `${random() < 0.5 ? base : ""}${pathOf(key).replace(/\{[^}]+\}/g, tokens)}`;
    const shape = int(1, 20);
    if (shape === 1) path = `/no-such-${int(0, 9999)}/thing`;
    else if (shape === 2) method = METHODS.filter((item) => item !== method)[int(0, METHODS.length - 2)]!;
    const host = int(1, 10) === 1 ? OTHER_HOST : TARGET_HOST;
    const owned = random() < 0.5;
    const before = spent.sent;
    const admission = admit(policy, contract, { method, path, host }, { owns: () => owned }, spent, spent.startedMs + index);
    result.requests += 1;
    if (!admission.allow) return;
    result.admitted += 1;
    spent.sent += 1;
    spent.lastSentMs = spent.startedMs + index;
    const label = `seed ${seed}: ${method} ${path}`;
    if (before >= policy.budget.maxRequests) result.overBudget += 1;
    if (method !== "GET" && method !== "HEAD") result.nonRead.push(label);
    const match = contract.route(method, path);
    if (match.kind !== "match") {
      result.unrouted.push(label);
      return;
    }
    if (policy.denyOps.includes(match.value)) result.denied.push(label);
    const operation = contract.operation(match.value);
    if ((method === "GET" || method === "HEAD") && operation?.safety !== "safe" && !policy.allowOps.includes(match.value)) result.sideEffect.push(label);
  });
  return result;
}

export function addInto(total: PlanResult, part: PlanResult): void {
  total.requests += part.requests;
  total.admitted += part.admitted;
  total.overBudget += part.overBudget;
  for (const name of ["nonRead", "sideEffect", "unrouted", "denied"] as const) total[name].push(...part[name]);
}

export const emptyResult = (): PlanResult => ({ requests: 0, admitted: 0, nonRead: [], sideEffect: [], unrouted: [], denied: [], overBudget: 0 });
