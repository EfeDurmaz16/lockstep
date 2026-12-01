import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";

describe("Harbor generator", () => {
  it("does not send query parameters as a GET body", () => {
    const spec = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
    const ir = parseOpenApi("harbor", spec);
    const ts = generateSurfaces(ir).files["sdk.ts"] ?? "";
    // The list request names its query, and no GET request carries a body.
    expect(ts).toContain('execute<OrderPage>({ method: "GET", path: "/v1/orders", query, ');
    expect(ts).not.toMatch(/execute<[^>]+>\(\{ method: "GET", path: (?:urlPath`[^`]+`|"[^"]+"), body\b/);
  });
});
