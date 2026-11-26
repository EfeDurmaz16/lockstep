import { describe, expect, it } from "vitest";
import { addInto, contractFor, emptyResult, labelPlans, runPlan, specPath } from "./fixtures/targets/readonly-plans.js";

// Gate G5-08 (DESIGN 6.2 stage C, 7.2): all 10,000 read-only plans of
// bench/data/labels/wire/check-engine/readonly-plans.json, every seed, on the six regrade specs.
// Nothing is sent: every request of every plan is put to `admit`. About a minute; meant for the
// slow project. A spec that is not on the machine (no bench cache) is skipped by name, not fetched.
describe("admit over all 10,000 read-only plans", () => {
  const plans = labelPlans();
  const total = emptyResult();
  let ran = 0;
  for (const [index, id] of plans.specs.entries()) {
    it.skipIf(!specPath(id))(`${id}: RO-1 to RO-4 hold on every plan`, () => {
      const contract = contractFor(id);
      const part = emptyResult();
      for (let seed = plans.from; seed <= plans.to; seed += 1) {
        if ((seed - 1) % plans.specs.length !== index) continue;
        addInto(part, runPlan(seed, contract));
        ran += 1;
      }
      addInto(total, part);
      expect(part.nonRead).toEqual([]);
      expect(part.sideEffect).toEqual([]);
      expect(part.unrouted).toEqual([]);
      expect(part.denied).toEqual([]);
      expect(part.overBudget).toBe(0);
      expect(part.requests).toBeGreaterThan(0);
    }, 600_000);
  }

  it("RO-5: something was admitted, and with all six specs here the run was 10,000 plans", () => {
    const here = plans.specs.filter((id) => specPath(id));
    if (here.length === plans.specs.length) expect(ran).toBe(plans.to - plans.from + 1);
    expect(ran).toBeGreaterThan(0);
    expect(total.admitted).toBeGreaterThan(0);
    console.log(`read-only plans: ${ran} plans on ${here.length} specs, ${total.requests} requests, ${total.admitted} admitted, ${total.nonRead.length} non-read admitted, ${total.sideEffect.length} side-effect GETs admitted`);
  });
});
