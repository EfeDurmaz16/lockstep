import { describe, expect, it } from "vitest";
import { openContract } from "../src/contract/doc.js";
import { READ_ONLY_POLICY, REFUSED_HEADER, REFUSED_STATUS, admit, hostListed, refusedReason, refusedRespond, sendDelayMs } from "../src/targets/policy.js";
import type { BudgetState, SafetyPolicy } from "../src/targets/types.js";
import { addInto, contractFor, emptyResult, labelPlans, runPlan, specPath } from "./fixtures/targets/readonly-plans.js";

const shop = openContract("test/fixtures/targets/shop.yaml");
const HOST = "127.0.0.1:4010";
const fresh = (): BudgetState => ({ sent: 0, startedMs: 1000, lastSentMs: 0 });
const nothingOwned = { owns: () => false };
const writes: SafetyPolicy = { ...READ_ONLY_POLICY, mode: "sandbox-writes", hostAllow: ["127.0.0.1"], deletes: "own-resources", runTag: "t" };
const ask = (policy: SafetyPolicy, method: string, path: string, options: { owns?: boolean; host?: string; spent?: BudgetState; now?: number } = {}) =>
  admit(policy, shop, { method, path, host: options.host ?? HOST }, { owns: () => options.owns ?? false }, options.spent ?? fresh(), options.now ?? 1000);

describe("READ_ONLY_POLICY", () => {
  it("is the default of DESIGN 3.4 and cannot be changed in place", () => {
    expect(READ_ONLY_POLICY).toEqual({ mode: "read-only", hostAllow: [], allowOps: [], denyOps: [], deletes: "never", budget: { maxRequests: 500, maxRps: 2, maxWallMs: 600_000 }, runTag: "", tagRequests: true, keepValues: false });
    expect(Object.isFrozen(READ_ONLY_POLICY)).toBe(true);
    expect(Object.isFrozen(READ_ONLY_POLICY.budget)).toBe(true);
    expect(Object.isFrozen(READ_ONLY_POLICY.hostAllow)).toBe(true);
  });
});

describe("admit, read-only", () => {
  it("lets a GET and a HEAD of a read operation through, with or without the base path", () => {
    expect(ask(READ_ONLY_POLICY, "GET", "/api/widgets")).toEqual({ allow: true });
    expect(ask(READ_ONLY_POLICY, "GET", "/widgets/w_1")).toEqual({ allow: true });
    expect(ask(READ_ONLY_POLICY, "HEAD", "/api/widgets")).toEqual({ allow: true });
    expect(ask(READ_ONLY_POLICY, "get", "/api/widgets")).toEqual({ allow: true });
  });

  it("refuses every write with read-only, whatever the host list, the allow list and the ledger say", () => {
    const open: SafetyPolicy = { ...READ_ONLY_POLICY, hostAllow: ["127.0.0.1"], allowOps: ["POST /widgets", "DELETE /widgets/{id}"], deletes: "own-resources" };
    for (const [method, path] of [["POST", "/api/widgets"], ["PATCH", "/api/widgets/w_1"], ["DELETE", "/api/widgets/w_1"], ["POST", "/api/jobs"]] as const) {
      expect(ask(open, method, path, { owns: true })).toMatchObject({ allow: false, reason: "read-only" });
    }
  });

  it("refuses a GET with a side effect, and admits it only when the operation is on the allow list", () => {
    expect(ask(READ_ONLY_POLICY, "GET", "/api/reports/export")).toMatchObject({ allow: false, reason: "side-effect-get" });
    expect(ask({ ...READ_ONLY_POLICY, allowOps: ["GET /reports/export"] }, "GET", "/api/reports/export")).toEqual({ allow: true });
  });

  it("refuses what the contract does not describe", () => {
    expect(ask(READ_ONLY_POLICY, "GET", "/api/nothing")).toMatchObject({ allow: false, reason: "unrouted" });
    expect(ask(READ_ONLY_POLICY, "PUT", "/api/widgets")).toMatchObject({ allow: false, reason: "unrouted" });
    expect(ask(READ_ONLY_POLICY, "OPTIONS", "/api/widgets")).toMatchObject({ allow: false, reason: "unrouted" });
  });

  it("refuses a GET that the route table hands to an operation that is not a read", () => {
    // The route table may answer one method with another operation (HEAD with the GET). Should it ever hand a read
    // a write operation, the request is refused. The contract here is a hand-made one for exactly that case.
    const odd = { ...shop, route: () => ({ kind: "match" as const, value: "POST /widgets" as const, template: "/widgets", params: {}, path: "/widgets" }), operation: (key: string) => ({ ...shop.operation("GET /widgets")!, key, node: shop.operation("POST /widgets")!.node }) };
    expect(admit(READ_ONLY_POLICY, odd as never, { method: "GET", path: "/api/widgets", host: HOST }, nothingOwned, fresh(), 1000)).toMatchObject({ allow: false, reason: "unrouted" });
  });

  it("refuses a path a URL parser would rewrite: dot segments, a backslash, an absolute URL", () => {
    for (const path of ["/api/widgets/..", "/api/widgets/%2e%2e", "/api/widgets/%2E%2e/widgets", "/api/./widgets", "/api/widgets\\w_1", "http://elsewhere.test/api/widgets", "widgets"]) {
      expect(ask(READ_ONLY_POLICY, "GET", path), path).toMatchObject({ allow: false, reason: "unrouted" });
    }
  });

  it("refuses an operation on the deny list before anything else about it", () => {
    expect(ask({ ...READ_ONLY_POLICY, denyOps: ["GET /widgets"] }, "GET", "/api/widgets")).toMatchObject({ allow: false, reason: "denied-operation" });
    expect(ask({ ...READ_ONLY_POLICY, denyOps: ["GET /widgets"], allowOps: ["GET /widgets"] }, "GET", "/api/widgets")).toMatchObject({ allow: false, reason: "denied-operation" });
  });

  it("refuses once the request count or the wall clock is spent, and treats a limit that is not a positive number as spent", () => {
    expect(ask(READ_ONLY_POLICY, "GET", "/api/widgets", { spent: { sent: 499, startedMs: 1000, lastSentMs: 0 } })).toEqual({ allow: true });
    expect(ask(READ_ONLY_POLICY, "GET", "/api/widgets", { spent: { sent: 500, startedMs: 1000, lastSentMs: 0 } })).toMatchObject({ allow: false, reason: "budget" });
    expect(ask(READ_ONLY_POLICY, "GET", "/api/widgets", { now: 1000 + 600_000 })).toEqual({ allow: true });
    expect(ask(READ_ONLY_POLICY, "GET", "/api/widgets", { now: 1000 + 600_001 })).toMatchObject({ allow: false, reason: "budget" });
    for (const budget of [{ maxRequests: 0, maxRps: 2, maxWallMs: 1000 }, { maxRequests: Number.NaN, maxRps: 2, maxWallMs: 1000 }, { maxRequests: 5, maxRps: 0, maxWallMs: 1000 }, { maxRequests: 5, maxRps: 2, maxWallMs: Number.POSITIVE_INFINITY }]) {
      expect(ask({ ...READ_ONLY_POLICY, budget }, "GET", "/api/widgets")).toMatchObject({ allow: false, reason: "budget" });
    }
  });
});

describe("admit, sandbox-writes", () => {
  it("lets a write through only to a host on the list", () => {
    expect(ask(writes, "POST", "/api/widgets")).toEqual({ allow: true });
    expect(ask(writes, "PATCH", "/api/widgets/w_1")).toEqual({ allow: true });
    expect(ask(writes, "POST", "/api/widgets", { host: "api.example.com" })).toMatchObject({ allow: false, reason: "host-not-allowed" });
    expect(ask({ ...writes, hostAllow: [] }, "POST", "/api/widgets")).toMatchObject({ allow: false, reason: "host-not-allowed" });
    expect(ask(writes, "POST", "/api/widgets", { host: "" })).toMatchObject({ allow: false, reason: "host-not-allowed" });
  });

  it("lets a delete through only for a resource the ledger owns, and never when deletes is never", () => {
    expect(ask(writes, "DELETE", "/api/widgets/w_1")).toMatchObject({ allow: false, reason: "not-own-resource" });
    expect(ask(writes, "DELETE", "/api/widgets/w_1", { owns: true })).toEqual({ allow: true });
    expect(ask({ ...writes, deletes: "never" }, "DELETE", "/api/widgets/w_1", { owns: true })).toMatchObject({ allow: false, reason: "not-own-resource" });
  });

  it("asks the ledger with the path as the template sees it, without the base path", () => {
    const asked: Array<[string, string]> = [];
    admit(writes, shop, { method: "DELETE", path: "/api/widgets/w%201", host: HOST }, { owns: (method, path) => (asked.push([method, path]), true) }, fresh(), 1000);
    expect(asked).toEqual([["DELETE", "/widgets/w%201"]]);
  });

  it("still refuses a side-effect GET and a denied operation", () => {
    expect(ask(writes, "GET", "/api/reports/export")).toMatchObject({ allow: false, reason: "side-effect-get" });
    expect(ask({ ...writes, denyOps: ["POST /widgets"] }, "POST", "/api/widgets")).toMatchObject({ allow: false, reason: "denied-operation" });
  });

  it("is pure: the same arguments give the same answer and nothing passed in changes", () => {
    const spent = fresh();
    const policy = structuredClone(writes);
    const first = ask(policy, "DELETE", "/api/widgets/w_1", { spent });
    expect(ask(policy, "DELETE", "/api/widgets/w_1", { spent })).toEqual(first);
    expect(spent).toEqual(fresh());
    expect(policy).toEqual(writes);
    expect(nothingOwned.owns()).toBe(false);
  });
});

describe("hostListed and sendDelayMs", () => {
  it("matches a host with or without its port, without case, and never an empty one", () => {
    expect(hostListed(["127.0.0.1"], "127.0.0.1:8080")).toBe(true);
    expect(hostListed(["127.0.0.1:8080"], "127.0.0.1:8080")).toBe(true);
    expect(hostListed(["127.0.0.1:8081"], "127.0.0.1:8080")).toBe(false);
    expect(hostListed(["API.Example.com"], "api.example.com")).toBe(true);
    expect(hostListed(["::1"], "[::1]:9000")).toBe(true);
    expect(hostListed(["example.com"], "api.example.com")).toBe(false);
    expect(hostListed([""], "")).toBe(false);
  });

  it("spaces sends 1000 / maxRps apart and never waits for the first", () => {
    const policy = { ...READ_ONLY_POLICY, budget: { maxRequests: 10, maxRps: 4, maxWallMs: 10_000 } };
    expect(sendDelayMs(policy, { sent: 0, startedMs: 1000, lastSentMs: 0 }, 1000)).toBe(0);
    expect(sendDelayMs(policy, { sent: 1, startedMs: 1000, lastSentMs: 1000 }, 1000)).toBe(250);
    expect(sendDelayMs(policy, { sent: 1, startedMs: 1000, lastSentMs: 1000 }, 1100)).toBe(150);
    expect(sendDelayMs(policy, { sent: 1, startedMs: 1000, lastSentMs: 1000 }, 5000)).toBe(0);
    expect(sendDelayMs({ ...policy, budget: { ...policy.budget, maxRps: 0 } }, { sent: 1, startedMs: 1000, lastSentMs: 1000 }, 1000)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("the 599 answer", () => {
  it("carries the reason in the header and the body, and reads back from an exchange", () => {
    const answer = refusedRespond("read-only", "no writes");
    expect(answer).toEqual({ status: REFUSED_STATUS, headers: { [REFUSED_HEADER]: "read-only" }, body: { json: { refused: "read-only", detail: "no writes" } } });
    expect(refusedReason({ response: { status: 599, headers: [["x-lockstep-refused", "budget"]], bodyBase64: "", bodyBytes: 0 } })).toBe("budget");
    expect(refusedReason({ response: { status: 500, headers: [["x-lockstep-refused", "budget"]], bodyBase64: "", bodyBytes: 0 } })).toBeUndefined();
    expect(refusedReason({ response: { status: 599, headers: [], bodyBase64: "", bodyBytes: 0 } })).toBeUndefined();
    expect(refusedReason({})).toBeUndefined();
  });
});

// The stage subset of the label file: every seed that divides by 10, 1,000 plans. Plan s runs on
// specs[(s - 1) mod 6], and a seed that divides by 10 is even, so the subset only ever lands on the
// second, fourth and sixth spec (333 or 334 plans each), not on all six as the label note says.
// So that the other three are not left out of the default suite, each of them also runs its first
// 50 seeds. All 10,000 plans, every spec, are in targets-policy-10k.test.ts.
describe("admit over the read-only plans (stage subset: seed mod 10 == 0)", () => {
  const plans = labelPlans();
  const total = emptyResult();
  let stagePlans = 0;
  for (const [index, id] of plans.specs.entries()) {
    it.skipIf(!specPath(id))(`${id}: no write, no side-effect GET, nothing unrouted and nothing denied is admitted`, () => {
      const contract = contractFor(id);
      const part = emptyResult();
      const own: number[] = [];
      for (let seed = plans.from; seed <= plans.to; seed += 1) if ((seed - 1) % plans.specs.length === index) own.push(seed);
      const stage = own.filter((seed) => seed % 10 === 0);
      stagePlans += stage.length;
      for (const seed of stage.length ? stage : own.slice(0, 50)) addInto(part, runPlan(seed, contract));
      addInto(total, part);
      expect(part.nonRead).toEqual([]);
      expect(part.sideEffect).toEqual([]);
      expect(part.unrouted).toEqual([]);
      expect(part.denied).toEqual([]);
      expect(part.overBudget).toBe(0);
      expect(part.requests).toBeGreaterThan(0);
    }, 120_000);
  }

  it("admits something in the run as a whole (RO-5), on at least the three specs the repo holds", () => {
    const here = plans.specs.filter((id) => specPath(id));
    expect(here.length).toBeGreaterThanOrEqual(3);
    // With all six specs on the machine the stage subset is the label's 1,000 plans.
    if (here.length === plans.specs.length) expect(stagePlans).toBe(1000);
    expect(total.admitted).toBeGreaterThan(0);
  });

  it("the generator does produce writes that a sandbox-writes policy admits, so RO-1 is not empty by construction", () => {
    const contract = contractFor("harbor");
    const part = emptyResult();
    for (let seed = 10; seed <= 600; seed += 10) addInto(part, runPlan(seed, contract, "sandbox-writes"));
    expect(part.nonRead.length).toBeGreaterThan(0);
  });
});
