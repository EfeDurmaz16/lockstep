import { describe, expect, it } from "vitest";
import { POLAR_OFFICIAL_ROUTES, POLAR_OFFICIAL_TS } from "../../lab/polar-official.js";
import { POLAR_SAFE_LISTS_EXPANDED } from "../../lab/polar-live.js";

describe("polar official adapter map", () => {
  it("covers every safe list and retrieve without inventing methods", () => {
    for (const target of POLAR_SAFE_LISTS_EXPANDED) {
      expect(POLAR_OFFICIAL_ROUTES[target.id], target.id).toBeDefined();
      if (target.retrieve) {
        expect(POLAR_OFFICIAL_ROUTES[target.retrieve.id], target.retrieve.id).toBeDefined();
      }
    }
    expect(POLAR_OFFICIAL_TS.importPath).toBe("@polar-sh/sdk/2026-04");
    expect(POLAR_OFFICIAL_ROUTES["organizations:get"]?.get).toBe("get");
    expect(POLAR_OFFICIAL_ROUTES["webhooks:list_webhook_endpoints"]?.list).toBe("listWebhookEndpoints");
  });
});
