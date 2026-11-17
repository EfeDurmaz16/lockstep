import { describe, expect, it } from "vitest";
import { firstSlug, formatPolarMatrix, formatPolarProbe, type PolarMatrixResult } from "../../lab/polar-live.js";

describe("polar live summaries", () => {
  it("prints status and keys, not bodies", () => {
    const line = formatPolarProbe({
      id: "organizations:list",
      host: "sandbox-api.polar.sh",
      path: "/v1/organizations/?limit=1",
      status: 200,
      ok: true,
      keys: ["items", "pagination"],
      itemCount: 1,
    });
    expect(line).toContain("200");
    expect(line).toContain("items=1");
    expect(line).not.toMatch(/polar_oat_|Bearer /);
  });

  it("formats a matrix of lists and retrieves", () => {
    const result: PolarMatrixResult = {
      lists: [
        {
          id: "organizations:list",
          host: "sandbox-api.polar.sh",
          path: "/v1/organizations/?limit=5",
          status: 200,
          ok: true,
          keys: ["items", "pagination"],
          itemCount: 1,
          capturedId: true,
          itemKeys: ["id", "name", "slug"],
        },
      ],
      retrieves: [
        {
          id: "organizations:get",
          host: "sandbox-api.polar.sh",
          path: "/v1/organizations/org_x",
          status: 200,
          ok: true,
          keys: ["id", "name", "slug"],
          capturedId: true,
        },
      ],
    };
    const text = formatPolarMatrix(result);
    expect(text).toContain("PASS list");
    expect(text).toContain("PASS retrieve");
    expect(text).toContain("2/2 HTTP 2xx");
    expect(text).not.toContain("org_x");
  });

  it("captures slug from a list envelope without requiring a network call", () => {
    expect(firstSlug({ items: [{ id: "org_x", slug: "acme" }], pagination: {} })).toBe("acme");
    expect(firstSlug({ items: [] })).toBeUndefined();
  });
});
