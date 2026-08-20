import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { runLocalCheck } from "../src/check.js";
import { generateSurfaces } from "../src/generate.js";

describe("local check", () => {
  it("generates surfaces and matches HTTP on Harbor's reference server", async () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const report = await runLocalCheck(ir, 12);
    expect(report.ok).toBe(true);
    expect(report.findings).toBe(0);
  });

  it("generates surfaces and matches HTTP on the Polar slice reference server", async () => {
    const ir = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    const sdk = generateSurfaces(ir).files["sdk.ts"] ?? "";
    expect(sdk).toContain("class ApiError");
    expect(sdk).toContain("this.customers =");
    const report = await runLocalCheck(ir, 20);
    expect(report.ok).toBe(true);
    expect(report.scenarios).toBeGreaterThan(0);
    expect(report.findings).toBe(0);
  });
});
