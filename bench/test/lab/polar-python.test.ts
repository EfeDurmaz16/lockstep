import { describe, expect, it } from "vitest";
import { POLAR_SAFE_LISTS_EXPANDED } from "../../lab/polar-live.js";
import {
  formatPolarPythonCompare,
  POLAR_OFFICIAL_PY,
  POLAR_OFFICIAL_PY_ROUTES,
  stepsForPolarPython,
} from "../../lab/polar-python.js";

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

  it("prints Organization extras named by spec-vs-wire, not a hardcoded sentence", () => {
    const text = formatPolarPythonCompare({
      package: POLAR_OFFICIAL_PY,
      rows: [
        {
          id: "organizations:list",
          http: { id: "organizations:list", host: "sandbox-api.polar.sh", path: "/v1/organizations/", status: 200, ok: true, keys: [] },
          sdkOk: true,
          match: false,
          class: "spec-lag",
          cause: "$.items[0].bio: missing on official Python",
        },
      ],
      matched: 0,
      compared: 1,
      specLagFields: ["bio", "company", "twitter_username"],
    });
    expect(text).toContain("bio, company, twitter_username");
    expect(text).toContain("spec-vs-wire engine");
  });
});
