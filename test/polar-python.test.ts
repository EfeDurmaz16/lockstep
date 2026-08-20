import { describe, expect, it } from "vitest";
import { POLAR_SAFE_LISTS_EXPANDED } from "../src/polar-live.js";
import { POLAR_OFFICIAL_PY, POLAR_OFFICIAL_PY_ROUTES, stepsForPolarPython } from "../src/polar-python.js";

describe("polar official python adapter map", () => {
  it("covers every safe list and retrieve without inventing methods", () => {
    for (const target of POLAR_SAFE_LISTS_EXPANDED) {
      expect(POLAR_OFFICIAL_PY_ROUTES[target.id], target.id).toBeDefined();
      if (target.retrieve && target.retrieve.id !== "refunds:get") {
        expect(POLAR_OFFICIAL_PY_ROUTES[target.retrieve.id], target.retrieve.id).toBeDefined();
      }
    }
    expect(POLAR_OFFICIAL_PY_ROUTES["refunds:get"]).toBeUndefined();
    expect(POLAR_OFFICIAL_PY.importPath).toBe("polar.v2026_04");
    expect(POLAR_OFFICIAL_PY_ROUTES["organizations:get"]?.get).toBe("get");
    expect(POLAR_OFFICIAL_PY_ROUTES["webhooks:list_webhook_endpoints"]?.list).toBe("list_webhook_endpoints");
    expect(POLAR_OFFICIAL_PY_ROUTES["checkout-links:list"]?.resource).toBe("checkout_links");
  });

  it("emits list then retrieve only when an id was captured", () => {
    const withId = stepsForPolarPython(POLAR_SAFE_LISTS_EXPANDED.slice(0, 1), {
      "organizations:list": "org_example",
    });
    expect(withId.map((step) => step.id)).toEqual(["organizations:list", "organizations:get"]);
    expect(withId[1]?.positional).toEqual(["org_example"]);
    const listOnly = stepsForPolarPython(POLAR_SAFE_LISTS_EXPANDED.slice(0, 1), {});
    expect(listOnly.map((step) => step.id)).toEqual(["organizations:list"]);
  });
});
